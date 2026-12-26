using TinadecTools.Tools.FileRW;

namespace TinadecTools.Tests;

public sealed class FileReaderTests : IDisposable
{
    private readonly WorkspaceTestDirectory _workspace = new();
    [Fact]
    public async Task ReadFile_ReturnsOneBasedLineNumbersAndOffsets()
    {
        var path = _workspace.CreateFile("reader.txt", "alpha\nbeta\n");

        var response = await FileReader.HandleAsync(new NormalFileReadParams
        {
            FilePath = path,
            StartRow = 1,
            EndRow = 2
        }, CancellationToken.None);

        Assert.True(response.Success, response.Error);
        Assert.Equal(2, response.AllContents.Count);
        Assert.Equal(1, response.AllContents[0].Content.LineNumber);
        Assert.Equal("alpha", response.AllContents[0].Content.Content);
        Assert.Equal(0, response.AllContents[0].Content.StartOffset);
        Assert.Equal(6, response.AllContents[0].Content.EndOffset);
        Assert.Equal(2, response.AllContents[1].Content.LineNumber);
        Assert.Equal("beta", response.AllContents[1].Content.Content);
        Assert.Equal(6, response.AllContents[1].Content.StartOffset);
        Assert.Equal(11, response.AllContents[1].Content.EndOffset);
    }

    [Fact]
    public async Task ReadFile_ReturnsEmptyResultForEmptyFile()
    {
        var path = _workspace.CreateFile("empty.txt", string.Empty);

        var response = await FileReader.HandleAsync(new NormalFileReadParams
        {
            FilePath = path,
            StartRow = 1,
            EndRow = 10
        }, CancellationToken.None);

        Assert.True(response.Success, response.Error);
        Assert.Empty(response.AllContents);
        Assert.NotEmpty(response.FileHash);
        Assert.Equal(0, response.TotalLines);
        Assert.False(response.Truncated);
        Assert.Null(response.NextStartRow);
    }

    [Fact]
    public async Task ReadFile_ReportsTruncationMetadataWhenSentinelLimitApplies()
    {
        var content = string.Join("\n", Enumerable.Range(1, 180).Select(i => $"line {i}")) + "\n";
        var path = _workspace.CreateFile("long.txt", content);

        var first = await FileReader.HandleAsync(new NormalFileReadParams
        {
            FilePath = path
        }, CancellationToken.None);

        Assert.True(first.Success, first.Error);
        Assert.Equal(150, first.AllContents.Count);
        Assert.Equal(180, first.TotalLines);
        Assert.Equal(1, first.StartRow);
        Assert.Equal(150, first.EndRow);
        Assert.True(first.Truncated);
        Assert.Equal(151, first.NextStartRow);

        var second = await FileReader.HandleAsync(new NormalFileReadParams
        {
            FilePath = path,
            StartRow = 151
        }, CancellationToken.None);

        Assert.True(second.Success, second.Error);
        Assert.Equal(30, second.AllContents.Count);
        Assert.Equal(180, second.TotalLines);
        Assert.Equal(151, second.StartRow);
        Assert.Equal(180, second.EndRow);
        Assert.False(second.Truncated);
        Assert.Null(second.NextStartRow);
    }

    public void Dispose() => _workspace.Dispose();
}
