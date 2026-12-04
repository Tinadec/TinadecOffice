using NLog;
using NLog.Targets;

namespace TinadecTools.Runtime;

/// <summary>
/// The wire protocol owns stdout, so console logging has to reach stderr. Nlog.config used to
/// carry stdErr="true", but NLog builds that attribute's Layout&lt;bool&gt; through reflection that
/// Native AOT cannot satisfy, and loading the file then throws before any tool runs. The attribute
/// moved here, where the assignment is a reference the AOT compiler can see.
/// </summary>
internal static class ConsoleLogRedirect
{
    private const string ConsoleTargetName = "console";

    public static void Apply()
    {
        LogManager.ConfigurationChanged += (_, _) => Redirect();
        Redirect();
    }

    private static void Redirect()
    {
        var target = LogManager.Configuration?.FindTargetByName<ConsoleTarget>(ConsoleTargetName);
        if (target is not null) target.StdErr = true;
    }
}
