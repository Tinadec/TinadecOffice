using Microsoft.EntityFrameworkCore;

namespace TinadecCore.Models;

/// <summary>
/// Routes are one active row per (tenant, workspace, purpose). SQLite's legacy unique index includes
/// nullable project_id/deleted_at (where NULL != NULL), so duplicate active rows can exist on disk.
/// Readers pick the canonical row deterministically instead of throwing on SingleOrDefaultAsync;
/// ControlPlaneService soft-deletes the losers so the change also reaches models.toml.
/// </summary>
public static class ModelRouteLookup
{
    public static IQueryable<ModelRouteRecord> Active(ModelControlDbContext db, Guid tenantId, Guid? workspaceId, string purpose) =>
        db.Routes.Where(x => x.Purpose == purpose && x.TenantId == tenantId && x.WorkspaceId == workspaceId && x.DeletedAt == null);

    public static IQueryable<ModelRouteRecord> ActiveAll(ModelControlDbContext db, Guid tenantId, Guid? workspaceId) =>
        db.Routes.Where(x => x.TenantId == tenantId && x.WorkspaceId == workspaceId && x.DeletedAt == null);

    public static async Task<ModelRouteRecord?> FirstActiveAsync(ModelControlDbContext db, Guid tenantId, Guid? workspaceId, string purpose, CancellationToken ct)
    {
        // SQLite cannot ORDER BY DateTimeOffset in SQL; order in memory after materialization.
        var rows = await Active(db, tenantId, workspaceId, purpose).ToListAsync(ct).ConfigureAwait(false);
        return CanonicalRows(rows).FirstOrDefault();
    }

    public static IEnumerable<ModelRouteRecord> CanonicalRows(IEnumerable<ModelRouteRecord> rows) =>
        rows.GroupBy(x => x.Purpose, StringComparer.Ordinal)
            .Select(g => g.OrderBy(x => x.CreatedAt).ThenBy(x => x.Id).First());

    public static long SoftDeleteDuplicates(IEnumerable<ModelRouteRecord> duplicates, DateTimeOffset now, Guid principalId)
    {
        long offset = 0;
        foreach (var route in duplicates)
        {
            // Distinct DeletedAt keeps the (tenant, workspace, project, purpose, deleted_at) tuple
            // collision-free in validators for non-null project_id as well.
            SoftDelete(route, now.AddTicks(offset++), principalId);
        }
        return offset;
    }

    public static void SoftDelete(ModelRouteRecord route, DateTimeOffset now, Guid principalId)
    {
        route.DeletedAt = now;
        route.Revision++;
        route.UpdatedAt = now;
        route.UpdatedByPrincipalId = principalId;
    }
}
