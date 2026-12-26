using System.ComponentModel;
using System.ComponentModel.DataAnnotations;
using System.Text;
using System.Text.Json.Serialization;
using NLog;
using TinadecTools.Abstractions;

namespace TinadecTools.Tools.FileRW;

/// <summary>
/// One replacement line plus the anchor that proves the caller is editing the file
/// it thinks it is. Both members are required: the hash is checked before anything
/// is written, so a stale anchor is rejected instead of corrupting the file.
/// </summary>
public sealed class HashedLineContent
{
    [Required]
    [Description("The full replacement line text.")]
    [JsonPropertyName("content")] public string Content { get; set; } = string.Empty;

    [Required]
    [Description("The line_hash read_file returned for the line currently at this position, copied verbatim.")]
    [JsonPropertyName("hash")] public string Hash { get; set; } = string.Empty;
}

public sealed class ReplaceLinesParams
{
    [Required]
    [Description("Absolute path of the file to edit, inside the workspace.")]
    [JsonPropertyName("filepath")] public string FilePath { get; set; } = string.Empty;

    [Required]
    [Description("1-based first line to replace.")]
    [JsonPropertyName("start_row")] public int StartRow { get; set; }

    [Required]
    [Description("1-based last line to replace (inclusive). Equals start_row for a single line.")]
    [JsonPropertyName("end_row")] public int EndRow { get; set; }

    [Required]
    [Description("Replacement lines, each carrying the anchor hash of the line it replaces. The count must match the replaced range.")]
    [JsonPropertyName("content")] public List<HashedLineContent> Content { get; set; } = new();
}

public sealed class FileHashMutationParams
{
    [Required]
    [Description("Absolute path of the file to edit, inside the workspace.")]
    [JsonPropertyName("filepath")] public string FilePath { get; set; } = string.Empty;

    [Required]
    [Description("0-based byte offset the mutation starts at.")]
    [JsonPropertyName("start_offset")] public long StartOffset { get; set; }

    [Required]
    [Description("Number of bytes to replace or delete.")]
    [JsonPropertyName("length")] public long Length { get; set; }

    [Required]
    [Description("Replacement text (UTF-8).")]
    [JsonPropertyName("content")] public string Content { get; set; } = string.Empty;

    [Required]
    [Description("Current whole-file hash, as returned by a previous read or edit of this file.")]
    [JsonPropertyName("file_hash")] public string FileHash { get; set; } = string.Empty;
}

public sealed class InsertLineParams
{
    [Required]
    [Description("Absolute path of the file to edit, inside the workspace.")]
    [JsonPropertyName("filepath")] public string FilePath { get; set; } = string.Empty;

    [Required]
    [Description("1-based line number the insertion is anchored to.")]
    [JsonPropertyName("line_number")] public int LineNumber { get; set; }

    [Description("Insert before or after the anchor line: \"before\" or \"after\".")]
    [JsonPropertyName("position")] public string Position { get; set; } = "after";

    [Required]
    [Description("Lines to insert.")]
    [JsonPropertyName("content")] public List<string> Content { get; set; } = new();

    [Required]
    [Description("Current whole-file hash, as returned by a previous read or edit of this file.")]
    [JsonPropertyName("file_hash")] public string FileHash { get; set; } = string.Empty;
}

public sealed class DeleteLineParams
{
    [Required]
    [Description("Absolute path of the file to edit, inside the workspace.")]
    [JsonPropertyName("filepath")] public string FilePath { get; set; } = string.Empty;

    [Required]
    [Description("1-based first line to delete.")]
    [JsonPropertyName("start_row")] public int StartRow { get; set; }

    [Required]
    [Description("1-based last line to delete (inclusive).")]
    [JsonPropertyName("end_row")] public int EndRow { get; set; }

    [Required]
    [Description("Current whole-file hash, as returned by a previous read or edit of this file.")]
    [JsonPropertyName("file_hash")] public string FileHash { get; set; } = string.Empty;
}

public sealed class FileMutationResponse
{
    [JsonPropertyName("success")] public bool Success { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
    [JsonPropertyName("file_hash")] public string FileHash { get; set; } = string.Empty;
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    [JsonPropertyName("added_lines")] public int? AddedLines { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    [JsonPropertyName("removed_lines")] public int? RemovedLines { get; set; }
}

[JsonSourceGenerationOptions(WriteIndented = true)]
[JsonSerializable(typeof(HashedLineContent))]
[JsonSerializable(typeof(ReplaceLinesParams))]
[JsonSerializable(typeof(FileHashMutationParams))]
[JsonSerializable(typeof(InsertLineParams))]
[JsonSerializable(typeof(DeleteLineParams))]
[JsonSerializable(typeof(FileMutationResponse))]
internal partial class FileWriterJsonContext : JsonSerializerContext { }

public static class FileWriter
{
    private static readonly Logger Logger = LogManager.GetLogger(typeof(FileWriter).FullName!);

    [ToolFunction("replace_lines", RequiresApproval = true,
        Description = "Replace a contiguous 1-based line range (start_row..end_row) with the same number of new lines. Each content item is {content, hash}, where hash is the line_hash that read_file returned for the line being replaced, copied verbatim (e.g. \"12|AB\"). A stale hash is rejected before anything is written - re-read and retry. To change the number of lines, use insert_line or delete_line. Approval-gated.")]
    public static ValueTask<FileMutationResponse> ReplaceLinesAsync(
        ReplaceLinesParams args,
        CancellationToken cancellationToken)
    {
        var expectedCount = args.Content?.Count ?? 0;
        return RunMutationAsync(args.FilePath, "replace_lines", async file =>
        {
            var (startLine, endLine, rangeCount) = GetReplaceRange(args);
            await ValidateLineAnchorsAsync(file, args.Content!, startLine, endLine, rangeCount, cancellationToken)
                .ConfigureAwait(false);

            await file.ReplaceLines(
                    startLine,
                    endLine,
                    args.Content!.Select(line => line.Content).ToArray())
                .ConfigureAwait(false);
        }, cancellationToken, addedLines: expectedCount, removedLines: expectedCount);
    }

    [ToolFunction("replace_bytes", RequiresApproval = true, Description = "Replace length bytes at start_offset with content (UTF-8). filepath is an absolute path inside the workspace; start_offset is a 0-based byte offset; file_hash is the current whole-file hash from the last read_file or edit. Prefer replace_lines/insert_line/delete_line for text. Approval-gated.")]
    public static ValueTask<FileMutationResponse> ReplaceBytesAsync(
        FileHashMutationParams args,
        CancellationToken cancellationToken)
    {
        return RunHashCheckedMutationAsync(
            args.FilePath,
            "replace_bytes",
            args.FileHash,
            file => file.ReplaceBytes(args.StartOffset, args.Length, Encoding.UTF8.GetBytes(args.Content)),
            cancellationToken);
    }

    [ToolFunction("insert_bytes", RequiresApproval = true, Description = "Insert content (UTF-8) at start_offset. filepath is an absolute path inside the workspace; start_offset is a 0-based byte offset; file_hash is the current whole-file hash from the last read_file or edit. Prefer replace_lines/insert_line/delete_line for text. Approval-gated.")]
    public static ValueTask<FileMutationResponse> InsertBytesAsync(
        FileHashMutationParams args,
        CancellationToken cancellationToken)
    {
        return RunHashCheckedMutationAsync(
            args.FilePath,
            "insert_bytes",
            args.FileHash,
            file => file.InsertBytes(args.StartOffset, Encoding.UTF8.GetBytes(args.Content)),
            cancellationToken);
    }

    [ToolFunction("insert_byte", RequiresApproval = true, Description = "Alias of insert_bytes: insert content (UTF-8) at start_offset. filepath is an absolute path inside the workspace; start_offset is a 0-based byte offset; file_hash is the current whole-file hash from the last read_file or edit. Prefer replace_lines/insert_line/delete_line for text. Approval-gated.")]
    public static ValueTask<FileMutationResponse> InsertByteAsync(
        FileHashMutationParams args,
        CancellationToken cancellationToken)
    {
        return InsertBytesAsync(args, cancellationToken);
    }

    [ToolFunction("delete_bytes", RequiresApproval = true, Description = "Delete length bytes starting at start_offset. filepath is an absolute path inside the workspace; start_offset is a 0-based byte offset; file_hash is the current whole-file hash from the last read_file or edit. Prefer replace_lines/insert_line/delete_line for text. Approval-gated.")]
    public static ValueTask<FileMutationResponse> DeleteBytesAsync(
        FileHashMutationParams args,
        CancellationToken cancellationToken)
    {
        return RunHashCheckedMutationAsync(
            args.FilePath,
            "delete_bytes",
            args.FileHash,
            file => file.DeleteBytes(args.StartOffset, args.Length),
            cancellationToken);
    }

    [ToolFunction("insert_line", RequiresApproval = true,
        Description = "Insert whole lines before or after a 1-based anchor line. Requires file_hash: the current whole-file hash from the last read_file or from the previous edit's result (every edit returns the new file_hash). Approval-gated.")]
    public static ValueTask<FileMutationResponse> InsertLineAsync(
        InsertLineParams args,
        CancellationToken cancellationToken)
    {
        return RunHashCheckedMutationAsync(
            args.FilePath,
            "insert_line",
            args.FileHash,
            file =>
            {
                var lineNumber = ToZeroBasedLine(args.LineNumber, nameof(args.LineNumber));
                if (string.Equals(args.Position, "before", StringComparison.OrdinalIgnoreCase))
                    return file.InsertLinesBeforeLine(lineNumber, args.Content);

                if (string.Equals(args.Position, "after", StringComparison.OrdinalIgnoreCase))
                    return file.InsertLinesAfterLine(lineNumber, args.Content);

                throw new ArgumentException("position must be 'before' or 'after'.");
            },
            cancellationToken,
            addedLines: args.Content?.Count ?? 0,
            removedLines: 0);
    }

    [ToolFunction("delete_line", RequiresApproval = true,
        Description = "Delete a contiguous 1-based line range. Requires file_hash: the current whole-file hash from the last read_file or from the previous edit's result (every edit returns the new file_hash). Approval-gated.")]
    public static ValueTask<FileMutationResponse> DeleteLineAsync(
        DeleteLineParams args,
        CancellationToken cancellationToken)
    {
        var deletedCount = args.EndRow >= args.StartRow && args.StartRow >= 1 ? args.EndRow - args.StartRow + 1 : 0;
        return RunHashCheckedMutationAsync(
            args.FilePath,
            "delete_line",
            args.FileHash,
            file => file.DeleteLines(
                ToZeroBasedLine(args.StartRow, nameof(args.StartRow)),
                ToZeroBasedLine(args.EndRow, nameof(args.EndRow))),
            cancellationToken,
            addedLines: 0,
            removedLines: deletedCount);
    }

    private static ValueTask<FileMutationResponse> RunHashCheckedMutationAsync(
        string filePath,
        string operation,
        string expectedFileHash,
        Func<FileAccessor, Task> mutation,
        CancellationToken cancellationToken,
        int? addedLines = null,
        int? removedLines = null)
    {
        return RunMutationAsync(filePath, operation, async file =>
        {
            var actualFileHash = await file.ComputeFileHashAsync(cancellationToken).ConfigureAwait(false);
            if (!string.Equals(expectedFileHash, actualFileHash, StringComparison.Ordinal))
            {
                throw new InvalidOperationException(
                    $"REJECT {operation}: file_hash mismatch, expected {expectedFileHash}, actual {actualFileHash}.");
            }

            await mutation(file).ConfigureAwait(false);
        }, cancellationToken, addedLines, removedLines);
    }

    private static async ValueTask<FileMutationResponse> RunMutationAsync(
        string filePath,
        string operation,
        Func<FileAccessor, Task> mutation,
        CancellationToken cancellationToken,
        int? addedLines = null,
        int? removedLines = null)
    {
        try
        {
            var path = FileToolRuntime.ResolvePath(filePath, writable: true);
            var slot = FileToolRuntime.GetFileHandle(path);

            using (await slot.RwLock.WriteLockAsync(cancellationToken).ConfigureAwait(false))
            {
                using var file = FileToolRuntime.OpenWrite(path, cancellationToken);
                await mutation(file).ConfigureAwait(false);
                var newFileHash = await file.ComputeFileHashAsync(CancellationToken.None).ConfigureAwait(false);
                Logger.Debug("{operation}写入{path}成功，新file_hash为{fileHash}", operation, path, newFileHash);
                return new FileMutationResponse
                {
                    Success = true,
                    FileHash = newFileHash,
                    AddedLines = addedLines,
                    RemovedLines = removedLines
                };
            }
        }
        catch (OperationCanceledException ex)
        {
            Logger.Warn(ex, "{operation}被取消，文件为{path}", operation, filePath);
            return new FileMutationResponse { Success = false, Error = $"{operation} canceled." };
        }
        catch (Exception ex)
        {
            Logger.Warn(ex, "{operation}失败，文件为{path}", operation, filePath);
            return new FileMutationResponse { Success = false, Error = ex.Message };
        }
    }

    private static async Task ValidateLineAnchorsAsync(
        FileAccessor file,
        IReadOnlyList<HashedLineContent> expectedLines,
        int startLine,
        int endLine,
        int expectedCount,
        CancellationToken cancellationToken)
    {
        var currentLines = await file.ReadLines([new KeyValuePair<int, int>(startLine, endLine)])
            .ConfigureAwait(false);

        if (currentLines.Count != expectedCount)
            throw new InvalidOperationException("target lines could not be read for hash validation.");

        for (var index = 0; index < currentLines.Count; index++)
        {
            var currentLine = currentLines[index];
            var lineNumber = currentLine.LineNumber + 1;
            var actualHash = BuildLineHash(currentLine.Content, lineNumber);
            var expectedHash = expectedLines[index].Hash;

            if (!string.Equals(expectedHash, actualHash, StringComparison.Ordinal))
            {
                throw new InvalidOperationException(
                    $"REJECT line {lineNumber}: hash mismatch, expected {expectedHash}, actual {actualHash}.");
            }
        }
    }

    private static (int StartLine, int EndLine, int ExpectedCount) GetReplaceRange(ReplaceLinesParams args)
    {
        var startLine = ToZeroBasedLine(args.StartRow, nameof(args.StartRow));
        var endLine = ToZeroBasedLine(args.EndRow, nameof(args.EndRow));
        if (startLine > endLine)
            throw new ArgumentException("start_row must be less than or equal to end_row.");

        var expectedCount = endLine - startLine + 1;
        if (args.Content.Count != expectedCount)
            throw new ArgumentException($"content count {args.Content.Count} does not match target line count {expectedCount}.");

        return (startLine, endLine, expectedCount);
    }

    private static int ToZeroBasedLine(int lineNumber, string parameterName)
    {
        if (lineNumber < 1)
            throw new ArgumentOutOfRangeException(parameterName, "line number must be 1 or greater.");

        return lineNumber - 1;
    }

    private static string BuildLineHash(string content, int lineNumber)
    {
        return lineNumber + "|" + FileHashing.ComputeLineHash(content, lineNumber);
    }
}
