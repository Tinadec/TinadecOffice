using System.ComponentModel.DataAnnotations;
using System.Text;
using System.Text.Json.Serialization;
using TinadecTools.Abstractions;
using TinadecTools.Runtime;

namespace TinadecTools.Tools.FileRW;

public sealed class ListDirectoryParams
{
    [JsonPropertyName("path")] public string Path { get; set; } = ".";
    [JsonPropertyName("limit")] public int Limit { get; set; } = 100;
    [JsonPropertyName("cursor")] public string? Cursor { get; set; }
}

public sealed class StatPathParams
{
    [JsonPropertyName("path")] public string Path { get; set; } = ".";
}

public sealed class FileSystemEntry
{
    [JsonPropertyName("name")] public string Name { get; set; } = string.Empty;
    [JsonPropertyName("path")] public string Path { get; set; } = string.Empty;
    [JsonPropertyName("type")] public string Type { get; set; } = string.Empty;
    [JsonPropertyName("size")] public long Size { get; set; }
    [JsonPropertyName("modified_at")] public DateTime ModifiedAt { get; set; }
    [JsonPropertyName("is_readonly")] public bool IsReadOnly { get; set; }
    [JsonPropertyName("is_hidden")] public bool IsHidden { get; set; }
    [JsonPropertyName("link_target")] public string? LinkTarget { get; set; }
}

public sealed class ListDirectoryResponse
{
    [JsonPropertyName("success")] public bool Success { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
    [JsonPropertyName("entries")] public List<FileSystemEntry> Entries { get; set; } = new();
    [JsonPropertyName("has_more")] public bool HasMore { get; set; }
    [JsonPropertyName("next_cursor")] public string? NextCursor { get; set; }
}

public sealed class StatPathResponse
{
    [JsonPropertyName("success")] public bool Success { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
    [JsonPropertyName("entry")] public FileSystemEntry? Entry { get; set; }
}

public sealed class WriteFileParams
{
    [Required]
    [JsonPropertyName("filepath")] public string FilePath { get; set; } = string.Empty;
    [JsonPropertyName("content")] public string Content { get; set; } = string.Empty;
    [JsonPropertyName("content_base64")] public string? ContentBase64 { get; set; }
    [JsonPropertyName("file_hash")] public string? FileHash { get; set; }
}

public sealed class DeleteFileParams
{
    [Required]
    [JsonPropertyName("filepath")] public string FilePath { get; set; } = string.Empty;
    [Required]
    [JsonPropertyName("file_hash")] public string FileHash { get; set; } = string.Empty;
}

[JsonSourceGenerationOptions(WriteIndented = false)]
[JsonSerializable(typeof(ListDirectoryParams))]
[JsonSerializable(typeof(StatPathParams))]
[JsonSerializable(typeof(FileSystemEntry))]
[JsonSerializable(typeof(ListDirectoryResponse))]
[JsonSerializable(typeof(StatPathResponse))]
[JsonSerializable(typeof(WriteFileParams))]
[JsonSerializable(typeof(DeleteFileParams))]
[JsonSerializable(typeof(FileMutationResponse))]
internal partial class FileSystemToolsJsonContext : JsonSerializerContext { }

public static class FileSystemTools
{
    private const int MaxPageSize = 500;
    private static readonly UTF8Encoding Utf8NoBom = new(false);

    [ToolFunction("delete_file", RequiresApproval = true, Description = "Delete one regular workspace file after verifying its current file_hash. Directory and link deletion are not supported. Approval-gated.")]
    public static async ValueTask<FileMutationResponse> DeleteAsync(DeleteFileParams args, CancellationToken cancellationToken)
    {
        try
        {
            var path = FileToolRuntime.ResolvePath(args.FilePath, writable: true);
            if (new FileInfo(path).LinkTarget is not null) throw new InvalidOperationException("Deleting links is not supported.");
            var slot = FileToolRuntime.GetFileHandle(path);
            using (await slot.RwLock.WriteLockAsync(cancellationToken).ConfigureAwait(false))
            {
                using (var file = FileToolRuntime.OpenRead(path, cancellationToken))
                {
                    var hash = await file.ComputeFileHashAsync(cancellationToken).ConfigureAwait(false);
                    if (string.IsNullOrWhiteSpace(args.FileHash) || !string.Equals(args.FileHash, hash, StringComparison.Ordinal)) throw new InvalidOperationException("REJECT delete_file: file_hash mismatch.");
                }
                File.Delete(path);
            }
            return new FileMutationResponse { Success = true };
        }
        catch (Exception ex) { return new FileMutationResponse { Success = false, Error = ex.Message }; }
    }

    [ToolFunction("ls", Description = "List the entries of one directory in the run workspace. path must be an absolute path inside the workspace ('.' or omitted = the workspace root); supports pagination.")]
    public static ValueTask<ListDirectoryResponse> ListAsync(ListDirectoryParams args, CancellationToken cancellationToken)
    {
        try
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (args.Limit is < 1 or > MaxPageSize)
                throw new ArgumentOutOfRangeException(nameof(args.Limit), $"limit must be between 1 and {MaxPageSize}.");

            var directory = WorkspacePathResolver.ResolveDirectory(args.Path);
            var entries = Directory.EnumerateFileSystemEntries(directory)
                .Where(path => WorkspacePathResolver.IsAllowed(path))
                .Select(CreateEntry)
                .OrderBy(entry => entry.Name, NaturalNameComparer.Instance)
                .ThenBy(entry => entry.Path, StringComparer.OrdinalIgnoreCase)
                .ToList();

            var start = DecodeCursor(args.Cursor);
            if (start > entries.Count)
                throw new ArgumentException("cursor is no longer valid.", nameof(args.Cursor));

            var page = entries.Skip(start).Take(args.Limit).ToList();
            var next = start + page.Count;
            return ValueTask.FromResult(new ListDirectoryResponse
            {
                Success = true,
                Entries = page,
                HasMore = next < entries.Count,
                NextCursor = next < entries.Count ? EncodeCursor(next) : null
            });
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return ValueTask.FromResult(new ListDirectoryResponse { Success = false, Error = ex.Message });
        }
    }

    [ToolFunction("stat", Description = "Return metadata (type, size, timestamps, hash) of one workspace entry. path must be an absolute path inside the run workspace.")]
    public static ValueTask<StatPathResponse> StatAsync(StatPathParams args, CancellationToken cancellationToken)
    {
        try
        {
            cancellationToken.ThrowIfCancellationRequested();
            var path = WorkspacePathResolver.ResolvePath(args.Path, allowFinalLink: true);
            if (!WorkspacePathResolver.Exists(path))
                throw new FileNotFoundException($"Path '{args.Path}' does not exist.");

            return ValueTask.FromResult(new StatPathResponse { Success = true, Entry = CreateEntry(path) });
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return ValueTask.FromResult(new StatPathResponse { Success = false, Error = ex.Message });
        }
    }

    [ToolFunction("write_file", RequiresApproval = true, Description = "Create or overwrite a file in the run workspace. filepath must be an absolute path inside the workspace; missing parent directories inside the workspace are created. Overwriting an existing file requires its current file_hash. Approval-gated.")]
    public static async ValueTask<FileMutationResponse> WriteAsync(
        WriteFileParams args,
        CancellationToken cancellationToken)
    {
        try
        {
            var path = FileToolRuntime.ResolvePath(args.FilePath, writable: true);
            var parent = Path.GetDirectoryName(path);
            if (string.IsNullOrEmpty(parent))
                throw new InvalidOperationException("The target path has no parent directory inside the workspace.");

            if (args.ContentBase64 is not null && args.Content.Length > 0)
                throw new ArgumentException("Provide content or content_base64, not both.");
            var bytes = args.ContentBase64 is null ? Encoding.UTF8.GetBytes(NormalizeLineEndings(args.Content)) : Convert.FromBase64String(args.ContentBase64);
            ToolExecutionContext.CheckFileSize("write", bytes.LongLength);

            if (!Directory.Exists(parent))
            {
                if (ToolExecutionContext.Current is { } context && !context.Boolean("write", "create_parent_directories", true))
                    throw new InvalidOperationException("Parent directory does not exist and write.create_parent_directories is disabled.");
                // The chain is created because an install is one file in a folder that is not there
                // yet: a workspace that never held a skill has no `skills/` either, and a second
                // "create the directory" tool would turn every install into two approvals for one
                // change. This widens nothing — ResolvePath bounded the path to the workspace and
                // walked the ancestors that exist for links, and a caller that can write any file in
                // the workspace can already address a path whose parents exist. A parent that exists
                // as a *file* still fails, from CreateDirectory, as it did before.
                Directory.CreateDirectory(parent);
            }

            var slot = FileToolRuntime.GetFileHandle(path);
            using (await slot.RwLock.WriteLockAsync(cancellationToken).ConfigureAwait(false))
            {
                if (!File.Exists(path))
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    await using (var output = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                    {
                        await output.WriteAsync(bytes, cancellationToken).ConfigureAwait(false);
                        await output.FlushAsync(CancellationToken.None).ConfigureAwait(false);
                    }
                    int? added = args.ContentBase64 is null ? CountTextLines(bytes) : null;
                    int? removed = args.ContentBase64 is null ? 0 : null;
                    using var createdFile = FileToolRuntime.OpenRead(path, cancellationToken);
                    var createdHash = await createdFile.ComputeFileHashAsync(CancellationToken.None).ConfigureAwait(false);
                    return new FileMutationResponse { Success = true, FileHash = createdHash, AddedLines = added, RemovedLines = removed };
                }
                else
                {
                    if (string.IsNullOrWhiteSpace(args.FileHash))
                        throw new InvalidOperationException("REJECT write_file: file_hash is required when overwriting an existing file.");

                    using var writableFile = FileToolRuntime.OpenWrite(path, cancellationToken);
                    var actualHash = await writableFile.ComputeFileHashAsync(cancellationToken).ConfigureAwait(false);
                    if (!string.Equals(args.FileHash, actualHash, StringComparison.Ordinal))
                        throw new InvalidOperationException(
                            $"REJECT write_file: file_hash mismatch, expected {args.FileHash}, actual {actualHash}.");

                    int? added = null;
                    int? removed = null;
                    if (args.ContentBase64 is null)
                    {
                        var existingBytes = await writableFile.ReadAllBytesAsync(cancellationToken).ConfigureAwait(false);
                        (added, removed) = ComputeLineDiffStats(existingBytes, bytes);
                    }

                    await writableFile.ReplaceBytes(0, writableFile.Length, bytes).ConfigureAwait(false);
                    var overwrittenHash = await writableFile.ComputeFileHashAsync(CancellationToken.None).ConfigureAwait(false);
                    return new FileMutationResponse { Success = true, FileHash = overwrittenHash, AddedLines = added, RemovedLines = removed };
                }
            }
        }
        catch (OperationCanceledException)
        {
            return new FileMutationResponse { Success = false, Error = "write_file canceled." };
        }
        catch (Exception ex)
        {
            return new FileMutationResponse { Success = false, Error = ex.Message };
        }
    }

    private static int CountTextLines(byte[] bytes)
    {
        if (bytes.Length == 0) return 0;
        return SplitNormalizedLines(Encoding.UTF8.GetString(bytes)).Length;
    }

    private static (int Added, int Removed) ComputeLineDiffStats(byte[] oldBytes, byte[] newBytes)
    {
        var oldLines = oldBytes.Length == 0 ? [] : SplitNormalizedLines(Encoding.UTF8.GetString(oldBytes));
        var newLines = newBytes.Length == 0 ? [] : SplitNormalizedLines(Encoding.UTF8.GetString(newBytes));

        var prefix = 0;
        var minLen = Math.Min(oldLines.Length, newLines.Length);
        while (prefix < minLen && string.Equals(oldLines[prefix], newLines[prefix], StringComparison.Ordinal))
            prefix++;

        var suffix = 0;
        while (suffix < minLen - prefix
            && string.Equals(oldLines[oldLines.Length - 1 - suffix], newLines[newLines.Length - 1 - suffix], StringComparison.Ordinal))
            suffix++;

        var removed = oldLines.Length - prefix - suffix;
        var added = newLines.Length - prefix - suffix;
        return (Math.Max(0, added), Math.Max(0, removed));
    }

    private static string[] SplitNormalizedLines(string text)
    {
        var normalized = text.Replace("\r\n", "\n").Replace('\r', '\n');
        if (normalized.EndsWith('\n')) normalized = normalized[..^1];
        return normalized.Length == 0 ? [] : normalized.Split('\n');
    }

    private static FileSystemEntry CreateEntry(string path)
    {
        var attributes = File.GetAttributes(path);
        var isLink = (attributes & FileAttributes.ReparsePoint) != 0;
        var isDirectory = (attributes & FileAttributes.Directory) != 0;
        FileSystemInfo info = isDirectory ? new DirectoryInfo(path) : new FileInfo(path);
        return new FileSystemEntry
        {
            Name = info.Name,
            Path = WorkspacePathResolver.ToWorkspaceRelativePath(path),
            Type = isLink ? "link" : isDirectory ? "directory" : "file",
            Size = isDirectory ? 0 : ((FileInfo)info).Length,
            ModifiedAt = info.LastWriteTimeUtc,
            IsReadOnly = (attributes & FileAttributes.ReadOnly) != 0,
            IsHidden = (attributes & FileAttributes.Hidden) != 0,
            LinkTarget = isLink ? info.LinkTarget : null
        };
    }

    private static string NormalizeLineEndings(string content) => content.Replace("\r\n", "\n").Replace('\r', '\n');

    private static string EncodeCursor(int offset) => Convert.ToBase64String(Encoding.UTF8.GetBytes($"v1:{offset}"));

    private static int DecodeCursor(string? cursor)
    {
        if (string.IsNullOrWhiteSpace(cursor))
            return 0;

        try
        {
            var value = Encoding.UTF8.GetString(Convert.FromBase64String(cursor));
            if (!value.StartsWith("v1:", StringComparison.Ordinal) ||
                !int.TryParse(value[3..], out var offset) || offset < 0)
                throw new ArgumentException("cursor is invalid.", nameof(cursor));
            return offset;
        }
        catch (FormatException)
        {
            throw new ArgumentException("cursor is invalid.", nameof(cursor));
        }
    }

    private sealed class NaturalNameComparer : IComparer<string>
    {
        public static NaturalNameComparer Instance { get; } = new();

        public int Compare(string? left, string? right)
        {
            if (ReferenceEquals(left, right)) return 0;
            if (left is null) return -1;
            if (right is null) return 1;

            var leftIndex = 0;
            var rightIndex = 0;
            while (leftIndex < left.Length && rightIndex < right.Length)
            {
                if (char.IsDigit(left[leftIndex]) && char.IsDigit(right[rightIndex]))
                {
                    var leftEnd = ConsumeDigits(left, leftIndex);
                    var rightEnd = ConsumeDigits(right, rightIndex);
                    var numberComparison = CompareNumberRuns(left[leftIndex..leftEnd], right[rightIndex..rightEnd]);
                    if (numberComparison != 0) return numberComparison;
                    leftIndex = leftEnd;
                    rightIndex = rightEnd;
                    continue;
                }

                var comparison = char.ToUpperInvariant(left[leftIndex]).CompareTo(char.ToUpperInvariant(right[rightIndex]));
                if (comparison != 0) return comparison;
                leftIndex++;
                rightIndex++;
            }

            return left.Length.CompareTo(right.Length);
        }

        private static int ConsumeDigits(string value, int index)
        {
            while (index < value.Length && char.IsDigit(value[index])) index++;
            return index;
        }

        private static int CompareNumberRuns(string left, string right)
        {
            var leftTrimmed = left.TrimStart('0');
            var rightTrimmed = right.TrimStart('0');
            leftTrimmed = leftTrimmed.Length == 0 ? "0" : leftTrimmed;
            rightTrimmed = rightTrimmed.Length == 0 ? "0" : rightTrimmed;
            var lengthComparison = leftTrimmed.Length.CompareTo(rightTrimmed.Length);
            if (lengthComparison != 0) return lengthComparison;
            var valueComparison = string.CompareOrdinal(leftTrimmed, rightTrimmed);
            return valueComparison != 0 ? valueComparison : left.Length.CompareTo(right.Length);
        }
    }
}
