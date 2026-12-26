using System.Text.Json;
using System.Text.RegularExpressions;
using TinadecCore.Abstractions.Ports;

namespace TinadecCore.DmaEA;

/// <summary>
/// Defers heavy optional tool clusters (<c>browser_*</c> and mutating <c>tinadec_*</c>) behind a
/// compact <c>enable_tool_group</c> virtual tool on ordinary coding turns, while auto-exposing a
/// group immediately when the user's goal clearly mentions it.
/// </summary>
internal static partial class DeferredToolGroups
{
    internal const string EnableToolId = "enable_tool_group";
    internal const string BrowserGroup = "browser";
    internal const string TinadecConfigGroup = "tinadec_config";

    private static readonly JsonElement EnableToolSchema = JsonDocument.Parse("""
        {"type":"object","properties":{"groups":{"type":"array","items":{"type":"string","enum":["browser","tinadec_config"]},"minItems":1,"description":"Optional tool groups to unlock for the next turns in this run."}},"required":["groups"],"additionalProperties":false}
        """).RootElement.Clone();

    [GeneratedRegex(@"\b(browser|playwright|ego_lite|screenshot|click|login|captcha|2fa|ui|localhost)\b|https?://|浏览器|瀏覽器|网页|網頁|页面|頁面|截图|截圖|前端|登录|登入|点击|點擊", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex BrowserIntentRegex();

    [GeneratedRegex(@"\b(tinadec|tinadec_[a-z_]+|agent\s*pack|mcp\s*server|agent\s*mode|model\s*route|model\s*profile)\b|工作台配置|智能体配置|自定义模式|发布模式|编辑提示词|修改提示词|安装技能|模型路由|编辑智能体", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex TinadecConfigIntentRegex();

    internal static bool IsEnableTool(string? toolId) =>
        string.Equals(toolId, EnableToolId, StringComparison.OrdinalIgnoreCase);

    internal static string? GroupOf(string toolId)
    {
        if (toolId.StartsWith("browser_", StringComparison.OrdinalIgnoreCase))
            return BrowserGroup;
        if (CoreVirtualToolPolicy.IsTinadecConfig(toolId)
            && !string.Equals(toolId, "tinadec_inspect", StringComparison.OrdinalIgnoreCase))
            return TinadecConfigGroup;
        return null;
    }

    internal static IReadOnlyList<WorkerToolDescriptor> Apply(
        IReadOnlyList<WorkerToolDescriptor> descriptors,
        FullDuplexCheckpointV1? checkpoint)
    {
        if (descriptors.Count == 0 || checkpoint is null)
            return descriptors;

        var goal = checkpoint.UserGoal ?? string.Empty;
        var unlocked = new HashSet<string>(checkpoint.EnabledToolGroups, StringComparer.OrdinalIgnoreCase);
        if (BrowserIntentRegex().IsMatch(goal)) unlocked.Add(BrowserGroup);
        if (TinadecConfigIntentRegex().IsMatch(goal)) unlocked.Add(TinadecConfigGroup);

        var deferredCounts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        var kept = new List<WorkerToolDescriptor>(descriptors.Count);
        foreach (var tool in descriptors)
        {
            var group = GroupOf(tool.ToolId);
            if (group is not null && !unlocked.Contains(group))
            {
                deferredCounts[group] = deferredCounts.GetValueOrDefault(group) + 1;
                continue;
            }
            kept.Add(tool);
        }

        if (deferredCounts.Count == 0)
            return descriptors;

        var descriptions = new List<string>(deferredCounts.Count);
        if (deferredCounts.TryGetValue(BrowserGroup, out var browserCount))
            descriptions.Add($"'browser' ({browserCount} browser_run/snapshot/screenshot/click/type/handoff tools for web UI inspection)");
        if (deferredCounts.TryGetValue(TinadecConfigGroup, out var cfgCount))
            descriptions.Add($"'tinadec_config' ({cfgCount} tinadec_*_apply / tinadec_mode_publish tools for workspace self-configuration)");

        kept.Add(new WorkerToolDescriptor(
            EnableToolId,
            "Unlock deferred tool groups for this run when needed: " + string.Join("; ", descriptions)
            + ". Call this once before invoking a tool from a deferred group; the unlocked tools appear on your next turn.",
            EnableToolSchema));
        return kept;
    }

    internal static IReadOnlyList<string> ParseRequestedGroups(string? argumentsJson)
    {
        if (string.IsNullOrWhiteSpace(argumentsJson)) return [];
        try
        {
            using var doc = JsonDocument.Parse(argumentsJson);
            if (doc.RootElement.ValueKind != JsonValueKind.Object
                || !doc.RootElement.TryGetProperty("groups", out var groups)
                || groups.ValueKind != JsonValueKind.Array)
                return [];
            var result = new List<string>();
            foreach (var item in groups.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.String) continue;
                var value = item.GetString()?.Trim().ToLowerInvariant();
                if (value is BrowserGroup or TinadecConfigGroup && !result.Contains(value, StringComparer.Ordinal))
                    result.Add(value);
            }
            return result;
        }
        catch (JsonException)
        {
            return [];
        }
    }
}
