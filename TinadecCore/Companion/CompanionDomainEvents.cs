using System.Text.RegularExpressions;

namespace TinadecCore.Companion;

/// <summary>
/// Domain event raised whenever a companion profile is created, updated, or archived.
/// Subscribed to by cross-process bridges (e.g., TinadecDenv bridge) without polling.
/// </summary>
public sealed record CompanionChangedEventArgs(
    Guid TenantId,
    Guid CompanionId,
    string ChangeKind,
    CompanionAgentRecord Snapshot);

/// <summary>
/// Domain event raised whenever a companion joins or leaves a conversation or topic.
/// Carries optional source channel / external thread key so bridges can mirror membership
/// changes into bound external groups (e.g., TinadecDenv).
/// </summary>
public sealed record CompanionMembershipChangedEventArgs(
    Guid TenantId,
    Guid ConversationId,
    Guid? TopicId,
    Guid CompanionId,
    string Action,
    string? SourceChannel = null,
    string? ExternalThreadKey = null,
    Guid? ActorCompanionId = null);

/// <summary>
/// Domain event raised whenever an autonomous recruitment / pull-in event is created or
/// transitions state (<c>created</c>, <c>approved</c>, <c>rejected</c>, <c>undone</c>).
/// </summary>
public sealed record RecruitmentEventNotificationArgs(
    Guid TenantId,
    string ChangeKind,
    CompanionRecruitmentEventRecord Event,
    CompanionAgentRecord? TargetCompanion = null);

/// <summary>
/// Server-side mirror of the desktop vector avatar catalog (<c>apps/desktop/src/components/companion/avatarCatalog.ts</c>)
/// so autonomous recruitment always selects a valid, high-contrast vector avatar key (<c>vector:&lt;shape&gt;:&lt;ink&gt;</c>).
/// </summary>
public static partial class CompanionVectorAvatarCatalog
{
    public static readonly IReadOnlyList<string> AllShapes =
    [
        "whale", "star", "moon", "cloud", "spark", "bear", "puppy", "kitty", "bunny", "octopus",
        "sprout", "bloom", "acorn", "squircle", "gumdrop", "peanut", "saucer", "beacon", "pebbles", "plus"
    ];

    public static readonly IReadOnlyList<string> AutoShapes =
    [
        "star", "moon", "cloud", "octopus", "spark", "bear", "puppy",
        "sprout", "bloom", "squircle", "gumdrop", "peanut", "bunny", "kitty", "acorn"
    ];

    public static readonly IReadOnlyList<string> AllInks =
    [
        "indigo", "cobalt", "cyan", "emerald", "amber", "tangerine", "coral", "rose", "violet",
        "brown", "slate", "ink", "aurora"
    ];

    public static readonly IReadOnlyList<string> AutoInks =
    [
        "indigo", "cobalt", "cyan", "emerald", "amber", "tangerine", "coral", "rose", "violet"
    ];

    private static readonly Dictionary<string, string> ShapeAliases = new(StringComparer.OrdinalIgnoreCase)
    {
        ["dolphin"] = "whale",
        ["seahorse"] = "whale",
        ["starfish"] = "star",
        ["puffer"] = "cloud",
        ["crab"] = "octopus",
        ["jelly"] = "octopus",
        ["wave"] = "octopus",
        ["turtle"] = "acorn",
        ["cushion"] = "squircle",
        ["hex"] = "bloom",
        ["zed"] = "bear"
    };

    private static readonly Dictionary<string, string> InkAliases = new(StringComparer.OrdinalIgnoreCase)
    {
        ["deepseek"] = "indigo",
        ["blue"] = "cobalt",
        ["sky"] = "cyan",
        ["green"] = "emerald",
        ["yellow"] = "amber",
        ["orange"] = "tangerine",
        ["red"] = "coral",
        ["magenta"] = "rose",
        ["gray"] = "slate",
        ["graphite"] = "slate",
        ["black"] = "ink",
        ["charcoal"] = "ink"
    };

    private static readonly HashSet<string> ShapeSet = new(AllShapes, StringComparer.OrdinalIgnoreCase);
    private static readonly HashSet<string> InkSet = new(AllInks, StringComparer.OrdinalIgnoreCase);

    [GeneratedRegex("^#[0-9a-f]{6}$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex HexColorRegex();

    [GeneratedRegex("^img:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex CustomImageRegex();

    public static string? NormalizeRequestedAvatar(string? requested)
    {
        if (string.IsNullOrWhiteSpace(requested)) return null;
        var trimmed = requested.Trim();
        if (CustomImageRegex().IsMatch(trimmed))
            return "img:" + trimmed[4..].ToLowerInvariant();

        if (!trimmed.StartsWith("vector:", StringComparison.OrdinalIgnoreCase))
            return null;

        var rest = trimmed[7..];
        var parts = rest.Split(':', StringSplitOptions.TrimEntries);
        if (parts.Length == 0 || string.IsNullOrEmpty(parts[0]))
            return null;

        var shape = ResolveShape(parts[0]);
        if (shape is null) return null;

        var rawInk = parts.Length > 1 ? parts[1] : null;
        var ink = ResolveInk(rawInk) ?? "indigo";
        return $"vector:{shape}:{ink}";
    }

    public static string ResolveOrPickVectorAvatar(
        string? requested,
        string seed,
        IEnumerable<string?>? existingAvatars = null)
    {
        var normalized = NormalizeRequestedAvatar(requested);
        if (normalized is not null) return normalized;

        var used = new HashSet<string>(
            (existingAvatars ?? []).Where(x => !string.IsNullOrWhiteSpace(x)).Select(x => x!.Trim().ToLowerInvariant()),
            StringComparer.OrdinalIgnoreCase);

        var baseHash = Fnv1a32(string.IsNullOrWhiteSpace(seed) ? "specialist" : seed.Trim());
        var shapeStart = (int)(Mix32(baseHash) % (uint)AutoShapes.Count);
        var inkStart = (int)(Mix32(baseHash + 0x9E3779B9u) % (uint)AutoInks.Count);

        for (var offset = 0; offset < AutoShapes.Count; offset++)
        {
            var shape = AutoShapes[(shapeStart + offset) % AutoShapes.Count];
            var ink = AutoInks[(inkStart + offset) % AutoInks.Count];
            var candidate = $"vector:{shape}:{ink}";
            if (!used.Contains(candidate))
                return candidate;
        }

        return $"vector:{AutoShapes[shapeStart]}:{AutoInks[inkStart]}";
    }

    public static bool IsValidVectorAvatar(string? value) =>
        value is not null
        && value.StartsWith("vector:", StringComparison.OrdinalIgnoreCase)
        && NormalizeRequestedAvatar(value) is not null;

    private static string? ResolveShape(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var key = raw.Trim().ToLowerInvariant();
        if (ShapeSet.Contains(key)) return key;
        return ShapeAliases.TryGetValue(key, out var mapped) ? mapped : null;
    }

    private static string? ResolveInk(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var key = raw.Trim().ToLowerInvariant();
        if (HexColorRegex().IsMatch(key)) return key;
        if (InkSet.Contains(key)) return key;
        return InkAliases.TryGetValue(key, out var mapped) ? mapped : null;
    }

    private static uint Fnv1a32(string text)
    {
        unchecked
        {
            uint hash = 2166136261u;
            foreach (var ch in text)
            {
                hash ^= ch;
                hash *= 16777619u;
            }
            return hash;
        }
    }

    private static uint Mix32(uint value)
    {
        unchecked
        {
            value ^= value >> 16;
            value *= 0x85EBCA6Bu;
            value ^= value >> 13;
            value *= 0xC2B2AE35u;
            value ^= value >> 16;
            return value;
        }
    }
}
