using System.ComponentModel;
using System.Text.Json.Serialization;
using TinadecTools.Abstractions;
using TinadecTools.Runtime;
using TinadecTools.Tools.FileRW;

namespace TinadecTools.Tools.Git;

public sealed class GitWorktreeCreateArgs
{
    [JsonPropertyName("repository_path")] public required string RepositoryPath { get; set; }
    [JsonPropertyName("path")] public string? Path { get; set; }
    [JsonPropertyName("branch")] public required string Branch { get; set; }
    [JsonPropertyName("start_ref")] public string? StartRef { get; set; }
    [Description("Required: a short non-empty note restating what this call will do. It does not replace user approval - the call is still approval-gated.")]
    [JsonPropertyName("confirm_worktree_create")] public required string ConfirmWorktreeCreate { get; set; }
}

public sealed class GitWorktreeRemoveArgs
{
    [JsonPropertyName("repository_path")] public required string RepositoryPath { get; set; }
    [JsonPropertyName("path")] public required string Path { get; set; }
    [JsonPropertyName("force")] public bool Force { get; set; }
    [Description("Required: a short non-empty note restating what this call will do. It does not replace user approval - the call is still approval-gated.")]
    [JsonPropertyName("confirm_worktree_remove")] public required string ConfirmWorktreeRemove { get; set; }
}

public sealed class GitWorktreeMutationResult
{
    [JsonPropertyName("success")] public bool Success { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
    [JsonPropertyName("action")] public string Action { get; set; } = string.Empty;
    [JsonPropertyName("path")] public string? Path { get; set; }
    [JsonPropertyName("branch")] public string? Branch { get; set; }
    [JsonPropertyName("created_branch")] public bool CreatedBranch { get; set; }
    [JsonPropertyName("force")] public bool Force { get; set; }
    [JsonPropertyName("output")] public string? Output { get; set; }
    [JsonPropertyName("worktrees")] public List<GitWorktree> Worktrees { get; set; } = new();
}

[JsonSourceGenerationOptions(WriteIndented = false)]
[JsonSerializable(typeof(GitWorktreeCreateArgs))]
[JsonSerializable(typeof(GitWorktreeRemoveArgs))]
[JsonSerializable(typeof(GitWorktreeMutationResult))]
[JsonSerializable(typeof(GitWorktree))]
internal partial class GitWorktreeMutationToolsJsonContext : JsonSerializerContext { }

internal static class GitWorktreeMutationTools
{
    [ToolFunction("git_worktree_create", RequiresApproval = true, ConfirmationFields = ["confirm_worktree_create"], Description = "Create a new git worktree at path on a new branch (branch is required), starting from start_ref (default HEAD). Refused if path already exists. confirm_worktree_create must be a short non-empty note naming path and branch. The user still approves the call. repository_path must be an absolute path inside the workspace and point at a git worktree.")]
    public static async ValueTask<GitWorktreeMutationResult> CreateAsync(GitWorktreeCreateArgs args, CancellationToken ct)
    {
        ToolConfirmations.Require(args.ConfirmWorktreeCreate, nameof(args.ConfirmWorktreeCreate));
        var repo = GitCli.ResolveRepo(args.RepositoryPath ?? string.Empty, out var error, writable: true);
        if (repo is null) return Failure("create", error);
        var branch = args.Branch?.Trim();
        if (string.IsNullOrWhiteSpace(branch)) throw new InvalidOperationException("branch is required.");
        var valid = await GitCli.RunAsync(repo, ["check-ref-format", "--branch", branch], cancellationToken: ct).ConfigureAwait(false);
        if (!valid.Ok) return Failure("create", $"Invalid branch name '{branch}'.");

        var target = ResolveManagedPath(repo, args.Path, branch);
        if (Directory.Exists(target) || File.Exists(target)) return Failure("create", $"Worktree path '{target}' already exists.");
        Directory.CreateDirectory(System.IO.Path.GetDirectoryName(target)!);
        var exists = await GitCli.RunAsync(repo, ["show-ref", "--verify", "--quiet", $"refs/heads/{branch}"], cancellationToken: ct).ConfigureAwait(false);
        var command = new List<string> { "worktree", "add" };
        if (!exists.Ok)
        {
            var startRef = string.IsNullOrWhiteSpace(args.StartRef) ? "HEAD" : args.StartRef.Trim();
            GitCli.ValidateRevision(startRef, "start_ref");
            command.AddRange(["-b", branch, target, startRef]);
        }
        else command.AddRange([target, branch]);
        var execution = await GitCli.RunAsync(repo, command, cancellationToken: ct).ConfigureAwait(false);
        if (!execution.Ok) return Failure("create", execution.Stderr, target, branch);
        return await SuccessAsync(args.RepositoryPath, "create", target, branch, !exists.Ok, false, execution.Stdout, ct).ConfigureAwait(false);
    }

    [ToolFunction("git_worktree_remove", RequiresApproval = true, ConfirmationFields = ["confirm_worktree_remove"], Description = "Remove the git worktree at path (not the current one); force=true removes it even with local changes. confirm_worktree_remove must be a short non-empty note naming the path. The user still approves the call. repository_path must be an absolute path inside the workspace and point at a git worktree.")]
    public static async ValueTask<GitWorktreeMutationResult> RemoveAsync(GitWorktreeRemoveArgs args, CancellationToken ct)
    {
        ToolConfirmations.Require(args.ConfirmWorktreeRemove, nameof(args.ConfirmWorktreeRemove));
        var repo = GitCli.ResolveRepo(args.RepositoryPath ?? string.Empty, out var error, writable: true);
        if (repo is null) return Failure("remove", error);
        if (string.IsNullOrWhiteSpace(args.Path)) throw new InvalidOperationException("path is required.");
        var target = ResolveManagedPath(repo, args.Path, null);
        if (string.Equals(System.IO.Path.TrimEndingDirectorySeparator(target), System.IO.Path.TrimEndingDirectorySeparator(repo), OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal))
            return Failure("remove", "Cannot remove the current worktree.", target);
        var command = new List<string> { "worktree", "remove" };
        if (args.Force) command.Add("--force");
        command.Add(target);
        var execution = await GitCli.RunAsync(repo, command, cancellationToken: ct).ConfigureAwait(false);
        if (!execution.Ok) return Failure("remove", execution.Stderr, target, force: args.Force);
        return await SuccessAsync(args.RepositoryPath, "remove", target, null, false, args.Force, execution.Stdout, ct).ConfigureAwait(false);
    }

    private static string ResolveManagedPath(string repo, string? requested, string? branch)
    {
        var managedRoot = System.IO.Path.TrimEndingDirectorySeparator(
            System.IO.Path.GetFullPath(System.IO.Path.Combine(repo, ".tinadec", "worktrees")));
        var target = string.IsNullOrWhiteSpace(requested)
            ? System.IO.Path.GetFullPath(System.IO.Path.Combine(managedRoot, Slug(branch!)))
            : System.IO.Path.GetFullPath(requested, repo);
        var relative = System.IO.Path.GetRelativePath(managedRoot, target);
        if (relative == "." || relative == ".."
            || relative.StartsWith(".." + System.IO.Path.DirectorySeparatorChar, StringComparison.Ordinal)
            || relative.StartsWith(".." + System.IO.Path.AltDirectorySeparatorChar, StringComparison.Ordinal)
            || System.IO.Path.IsPathRooted(relative))
            throw new UnauthorizedAccessException("Worktree paths must stay inside .tinadec/worktrees.");
        // Keep .tinadec/worktrees off-limits to ordinary file/shell tools via WorkspaceStoragePolicy,
        // while allowing the approval-gated git_worktree_* tools to manage that exact subtree
        // (still refusing permanent host storage roots and symlink/junction traversal).
        if (WorkspaceStoragePolicy.ForbiddenRoots(WorkspacePathResolver.WorkspaceRoot)
            .Any(root => WorkspaceRootSet.IsWithin(root, managedRoot) || WorkspaceRootSet.IsWithin(root, target)))
            throw new UnauthorizedAccessException($"Path '{target}' is inside a protected host storage root.");
        WorkspacePathResolver.EnsureNoLinkTraversal(managedRoot, allowFinalLink: false);
        WorkspacePathResolver.EnsureNoLinkTraversal(target, allowFinalLink: false);
        return target;
    }

    private static string Slug(string value) => string.Concat(value.Select(ch => char.IsLetterOrDigit(ch) || ch is '-' or '_' or '.' ? ch : '-')).Trim('-');

    private static async Task<GitWorktreeMutationResult> SuccessAsync(string? repositoryPath, string action, string path, string? branch, bool createdBranch, bool force, string output, CancellationToken ct)
    {
        var list = await GitReadTools.WorktreeListAsync(new GitWorktreeListArgs { RepositoryPath = repositoryPath }, ct).ConfigureAwait(false);
        return new GitWorktreeMutationResult { Success = true, Action = action, Path = path, Branch = branch, CreatedBranch = createdBranch, Force = force, Output = output.Trim(), Worktrees = list.Worktrees };
    }

    private static GitWorktreeMutationResult Failure(string action, string error, string? path = null, string? branch = null, bool force = false) =>
        new() { Success = false, Action = action, Error = string.IsNullOrWhiteSpace(error) ? "Git worktree operation failed." : error.Trim(), Path = path, Branch = branch, Force = force };
}
