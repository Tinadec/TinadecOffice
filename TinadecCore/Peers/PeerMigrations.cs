using System.Data;
using Microsoft.EntityFrameworkCore;
using TinadecCore.Persistence;

namespace TinadecCore.Peers;

/// <summary>
/// Ensures default factory-safe <c>peer_inbound_settings</c> (<c>enabled = 0, listen_port = 48735</c>)
/// and idempotent SQLite + PostgreSQL schema reconciliation (including <c>transport = 'denv'</c> and
/// <c>companion_mode</c>/<c>companion_ids_json</c> columns on <c>peer_access_policies</c>).
/// </summary>
public sealed class PeerMigrations : IStorageMigrationParticipant
{
    private readonly IDbContextFactory<PeerDbContext> _dbFactory;
    private readonly TimeProvider _timeProvider;

    public PeerMigrations(IDbContextFactory<PeerDbContext> dbFactory, TimeProvider? timeProvider = null)
    {
        _dbFactory = dbFactory;
        _timeProvider = timeProvider ?? TimeProvider.System;
    }

    public async Task MigrateAsync(CancellationToken cancellationToken = default)
    {
        await EnsureWave2SchemaAndIndexesAsync(_dbFactory, _timeProvider, cancellationToken).ConfigureAwait(false);
        await EnsureInboundSettingsDefaultAsync(_dbFactory, _timeProvider, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Idempotent PostgreSQL DDL statements upgrading legacy peer tables to support
    /// <c>transport = 'denv'</c> and <c>companion_mode</c>/<c>companion_ids_json</c>.
    /// </summary>
    internal static IReadOnlyList<string> BuildPostgresDenvReconciliationSql() =>
    [
        "ALTER TABLE peer_access_policies ADD COLUMN IF NOT EXISTS companion_mode VARCHAR(32) NOT NULL DEFAULT 'all';",
        "ALTER TABLE peer_access_policies ADD COLUMN IF NOT EXISTS companion_ids_json TEXT NOT NULL DEFAULT '[]';",
        "ALTER TABLE peer_access_policies DROP CONSTRAINT IF EXISTS ck_peer_access_policies_companion_mode;",
        "ALTER TABLE peer_access_policies ADD CONSTRAINT ck_peer_access_policies_companion_mode CHECK (companion_mode IN ('all', 'selected', 'none'));",
        "ALTER TABLE peer_grants DROP CONSTRAINT IF EXISTS ck_peer_grants_transport;",
        "ALTER TABLE peer_grants ADD CONSTRAINT ck_peer_grants_transport CHECK (transport IN ('lan', 'relay', 'denv'));"
    ];

    internal static async Task EnsureWave2SchemaAndIndexesAsync(
        IDbContextFactory<PeerDbContext> dbFactory,
        TimeProvider timeProvider,
        CancellationToken cancellationToken = default)
    {
        _ = timeProvider;
        await using var db = await dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        await DbContextSchemaBootstrapper.EnsureTablesAsync(db, cancellationToken).ConfigureAwait(false);

        if (db.Database.IsSqlite())
        {
            await ReconcileSqliteDenvAndCompanionPolicyAsync(db, cancellationToken).ConfigureAwait(false);

            await db.Database.ExecuteSqlRawAsync(
                "CREATE UNIQUE INDEX IF NOT EXISTS \"ix_peer_shadow_ws_identity\" ON \"peer_shadow_workspaces\" (\"peer_device_id\", \"remote_project_id\");",
                cancellationToken).ConfigureAwait(false);
            await db.Database.ExecuteSqlRawAsync(
                "CREATE UNIQUE INDEX IF NOT EXISTS \"ix_peer_shadow_sess_identity\" ON \"peer_shadow_sessions\" (\"peer_device_id\", \"remote_session_id\");",
                cancellationToken).ConfigureAwait(false);
            await db.Database.ExecuteSqlRawAsync(
                "CREATE INDEX IF NOT EXISTS \"ix_peer_ingress_queue_fifo\" ON \"peer_ingress_queue\" (\"session_id\", \"stage\", \"enqueued_seq\");",
                cancellationToken).ConfigureAwait(false);
            await db.Database.ExecuteSqlRawAsync(
                "CREATE INDEX IF NOT EXISTS \"ix_peer_staged_attachments_session\" ON \"peer_staged_attachments\" (\"session_id\", \"status\");",
                cancellationToken).ConfigureAwait(false);
            await db.Database.ExecuteSqlRawAsync(
                "CREATE INDEX IF NOT EXISTS \"ix_peer_staged_attachments_expires\" ON \"peer_staged_attachments\" (\"expires_at\");",
                cancellationToken).ConfigureAwait(false);
            await db.Database.ExecuteSqlRawAsync(
                "CREATE INDEX IF NOT EXISTS \"ix_peer_delegation_run\" ON \"peer_delegation_links\" (\"parent_run_id\", \"status\");",
                cancellationToken).ConfigureAwait(false);
        }
        else
        {
            foreach (var sql in BuildPostgresDenvReconciliationSql())
            {
                await db.Database.ExecuteSqlRawAsync(sql, cancellationToken).ConfigureAwait(false);
            }
        }
    }

    private static async Task ReconcileSqliteDenvAndCompanionPolicyAsync(PeerDbContext db, CancellationToken cancellationToken)
    {
        var conn = db.Database.GetDbConnection();
        var shouldClose = conn.State != ConnectionState.Open;
        if (shouldClose)
        {
            await conn.OpenAsync(cancellationToken).ConfigureAwait(false);
        }
        try
        {
            // 1. Add companion_mode & companion_ids_json columns to legacy peer_access_policies tables.
            var policyColumns = await ReadSqliteColumnNamesAsync(conn, "peer_access_policies", cancellationToken).ConfigureAwait(false);
            if (policyColumns.Count > 0)
            {
                if (!policyColumns.Contains("companion_mode"))
                {
                    await ExecSqliteNonQueryAsync(
                        conn,
                        "ALTER TABLE \"peer_access_policies\" ADD COLUMN \"companion_mode\" TEXT NOT NULL DEFAULT 'all';",
                        cancellationToken).ConfigureAwait(false);
                }
                if (!policyColumns.Contains("companion_ids_json"))
                {
                    await ExecSqliteNonQueryAsync(
                        conn,
                        "ALTER TABLE \"peer_access_policies\" ADD COLUMN \"companion_ids_json\" TEXT NOT NULL DEFAULT '[]';",
                        cancellationToken).ConfigureAwait(false);
                }
            }

            // 2. Relax legacy CHECK (transport IN ('lan', 'relay')) constraint on peer_grants ONLY to allow 'denv' governance grants
            //    (peer_devices remains strictly 'lan' | 'relay' mTLS devices; Denv channels are projected read-only from DenvBridge).
            var grantsDdl = await ReadSqliteTableSqlAsync(conn, "peer_grants", cancellationToken).ConfigureAwait(false);
            if (!string.IsNullOrEmpty(grantsDdl) && !grantsDdl.Contains("'denv'", StringComparison.OrdinalIgnoreCase))
            {
                await RebuildSqliteTableAllowingDenvAsync(
                    conn,
                    tableName: "peer_grants",
                    createTableSql: """
                        CREATE TABLE "peer_grants__v2" (
                            "grant_id" TEXT NOT NULL CONSTRAINT "pk_peer_grants" PRIMARY KEY,
                            "controller_device_id" TEXT NOT NULL,
                            "display_name" TEXT NOT NULL,
                            "transport" TEXT NOT NULL,
                            "certificate_fingerprint" TEXT NOT NULL,
                            "account_identity" TEXT NULL,
                            "organization_id" TEXT NULL,
                            "granted_at" INTEGER NOT NULL,
                            "last_controlled_at" INTEGER NULL,
                            "revoked_at" INTEGER NULL,
                            CONSTRAINT "ck_peer_grants_transport" CHECK (transport IN ('lan', 'relay', 'denv'))
                        );
                        """,
                    columnsCsv: "\"grant_id\", \"controller_device_id\", \"display_name\", \"transport\", \"certificate_fingerprint\", \"account_identity\", \"organization_id\", \"granted_at\", \"last_controlled_at\", \"revoked_at\"",
                    postIndexSql:
                    [
                        "CREATE UNIQUE INDEX IF NOT EXISTS \"ix_peer_grants_controller\" ON \"peer_grants\" (\"transport\", \"controller_device_id\") WHERE revoked_at IS NULL;",
                        "CREATE INDEX IF NOT EXISTS \"ix_peer_grants_active\" ON \"peer_grants\" (\"revoked_at\", \"granted_at\");"
                    ],
                    cancellationToken).ConfigureAwait(false);
            }
        }
        finally
        {
            if (shouldClose)
            {
                await conn.CloseAsync().ConfigureAwait(false);
            }
        }
    }

    private static async Task RebuildSqliteTableAllowingDenvAsync(
        System.Data.Common.DbConnection conn,
        string tableName,
        string createTableSql,
        string columnsCsv,
        IReadOnlyList<string> postIndexSql,
        CancellationToken cancellationToken)
    {
        await ExecSqliteNonQueryAsync(conn, "PRAGMA foreign_keys = OFF;", cancellationToken).ConfigureAwait(false);
        try
        {
            await using var tx = await conn.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                await ExecSqliteNonQueryAsync(conn, $"DROP TABLE IF EXISTS \"{tableName}__v2\";", cancellationToken, tx).ConfigureAwait(false);
                await ExecSqliteNonQueryAsync(conn, createTableSql, cancellationToken, tx).ConfigureAwait(false);
                await ExecSqliteNonQueryAsync(
                    conn,
                    $"INSERT INTO \"{tableName}__v2\" ({columnsCsv}) SELECT {columnsCsv} FROM \"{tableName}\";",
                    cancellationToken,
                    tx).ConfigureAwait(false);
                await ExecSqliteNonQueryAsync(conn, $"DROP TABLE \"{tableName}\";", cancellationToken, tx).ConfigureAwait(false);
                await ExecSqliteNonQueryAsync(conn, $"ALTER TABLE \"{tableName}__v2\" RENAME TO \"{tableName}\";", cancellationToken, tx).ConfigureAwait(false);
                foreach (var idxSql in postIndexSql)
                {
                    await ExecSqliteNonQueryAsync(conn, idxSql, cancellationToken, tx).ConfigureAwait(false);
                }
                await tx.CommitAsync(cancellationToken).ConfigureAwait(false);
            }
            catch
            {
                await tx.RollbackAsync(cancellationToken).ConfigureAwait(false);
                throw;
            }
        }
        finally
        {
            await ExecSqliteNonQueryAsync(conn, "PRAGMA foreign_keys = ON;", cancellationToken).ConfigureAwait(false);
        }
    }

    private static async Task<HashSet<string>> ReadSqliteColumnNamesAsync(
        System.Data.Common.DbConnection conn,
        string tableName,
        CancellationToken cancellationToken)
    {
        var cols = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        await using var cmd = conn.CreateCommand();
        cmd.CommandText = $"PRAGMA table_info(\"{tableName}\");";
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            if (reader.FieldCount > 1 && !reader.IsDBNull(1))
            {
                cols.Add(reader.GetString(1));
            }
        }
        return cols;
    }

    private static async Task<string?> ReadSqliteTableSqlAsync(
        System.Data.Common.DbConnection conn,
        string tableName,
        CancellationToken cancellationToken)
    {
        await using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = $name;";
        var p = cmd.CreateParameter();
        p.ParameterName = "$name";
        p.Value = tableName;
        cmd.Parameters.Add(p);
        var result = await cmd.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false);
        return result as string;
    }

    private static async Task ExecSqliteNonQueryAsync(
        System.Data.Common.DbConnection conn,
        string sql,
        CancellationToken cancellationToken,
        System.Data.Common.DbTransaction? tx = null)
    {
        await using var cmd = conn.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = sql;
        await cmd.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }

    public async Task RecoverAsync(CancellationToken cancellationToken)
    {
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        var nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        await db.IngressQueue
            .Where(x => (x.Stage == "received" || x.Stage == "processing") && x.RunId == null)
            .ExecuteUpdateAsync(
                setters => setters
                    .SetProperty(x => x.Stage, "rejected")
                    .SetProperty(x => x.RejectErrorCode, "host_restarted")
                    .SetProperty(x => x.UpdatedAt, nowMs),
                cancellationToken)
            .ConfigureAwait(false);
    }

    internal static async Task<PeerInboundSettingsRecord> EnsureInboundSettingsDefaultAsync(
        IDbContextFactory<PeerDbContext> dbFactory,
        TimeProvider timeProvider,
        CancellationToken cancellationToken = default)
    {
        await using var db = await dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        var existing = await db.InboundSettings.AsNoTracking()
            .SingleOrDefaultAsync(x => x.Id == 1, cancellationToken)
            .ConfigureAwait(false);
        if (existing is not null)
        {
            return existing;
        }

        var nowMs = timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        var record = new PeerInboundSettingsRecord
        {
            Id = 1,
            LocalDeviceId = Guid.NewGuid().ToString("N"),
            DisplayName = ResolveDefaultDisplayName(),
            Enabled = 0,
            ListenPort = PeerConstants.DefaultListenPort,
            UpdatedAt = nowMs
        };

        db.InboundSettings.Add(record);
        try
        {
            await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
            return record;
        }
        catch (DbUpdateException)
        {
            await using var retryDb = await dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
            return await retryDb.InboundSettings.AsNoTracking()
                .SingleAsync(x => x.Id == 1, cancellationToken)
                .ConfigureAwait(false);
        }
    }

    internal static string ResolveDefaultDisplayName()
    {
        try
        {
            var machine = Environment.MachineName?.Trim();
            if (!string.IsNullOrWhiteSpace(machine))
            {
                return machine.Length <= 128 ? machine : machine[..128];
            }
        }
        catch
        {
            // Fall back to deterministic label when machine name cannot be read.
        }

        return "Tinadec Host";
    }
}
