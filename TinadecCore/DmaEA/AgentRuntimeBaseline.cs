using System.Text;

namespace TinadecCore.DmaEA;

public static class AgentRuntimeBaseline
{
    public const string EmbeddedResourceName = "TinadecCore.DmaEA.Configuration.default-agent-runtime.toml";

    public static string ShippedPath => Path.Combine(AppContext.BaseDirectory, "Configuration", "default-agent-runtime.toml");

    public static string Read() => File.Exists(ShippedPath) ? File.ReadAllText(ShippedPath) : ReadEmbedded();

    public static string ReadEmbedded()
    {
        using var stream = typeof(AgentRuntimeBaseline).Assembly.GetManifestResourceStream(EmbeddedResourceName)!;
        using var reader = new StreamReader(stream, Encoding.UTF8);
        return reader.ReadToEnd();
    }
}
