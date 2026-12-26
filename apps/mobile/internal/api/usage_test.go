package api

import "testing"

func TestSummarizeModelInvocationsPreservesUnpriced(t *testing.T) {
	mClaude := "claude-sonnet-4"
	mLocal := "qwen2.5-coder"
	inA, outA, totA := int64(900), int64(300), int64(1200)
	inB, outB, totB := int64(600), int64(200), int64(800)

	// Second record intentionally omits tokens (local/unpriced provider): NEVER coerce to 0.
	rows := []ModelInvocation{
		{ID: "1", ProviderInstanceID: "anth-1", ProviderName: "Anthropic", Model: &mClaude, InputTokens: &inA, OutputTokens: &outA, TotalTokens: &totA},
		{ID: "2", ProviderInstanceID: "ollama-1", ProviderName: "Ollama", Model: &mLocal, InputTokens: nil, OutputTokens: nil, TotalTokens: nil},
		{ID: "3", ProviderInstanceID: "anth-1", ProviderName: "Anthropic", Model: &mClaude, InputTokens: &inB, OutputTokens: &outB, TotalTokens: &totB},
	}

	sum := SummarizeModelInvocations(rows, false)
	if sum.Calls != 3 {
		t.Fatalf("Calls = %d, want 3", sum.Calls)
	}
	if sum.TotalTokens == nil || *sum.TotalTokens != 2000 {
		t.Fatalf("TotalTokens = %v, want 2000", sum.TotalTokens)
	}
	if sum.UnpricedCalls != 1 {
		t.Fatalf("UnpricedCalls = %d, want 1", sum.UnpricedCalls)
	}
	if len(sum.Groups) != 2 {
		t.Fatalf("len(Groups) = %d, want 2", len(sum.Groups))
	}
	if sum.Groups[0].Model != "claude-sonnet-4" || sum.Groups[0].Calls != 2 || sum.Groups[0].TotalTokens == nil || *sum.Groups[0].TotalTokens != 2000 {
		t.Fatalf("Groups[0] unexpected: %+v", sum.Groups[0])
	}
	if sum.Groups[1].Model != "qwen2.5-coder" || sum.Groups[1].TotalTokens != nil || sum.Groups[1].UnpricedCalls != 1 {
		t.Fatalf("unpriced group must keep nil TotalTokens, got %+v", sum.Groups[1])
	}

	// All-unpriced invocations must yield nil TotalTokens, never 0.
	onlyUnpriced := SummarizeModelInvocations(rows[1:2], true)
	if onlyUnpriced.TotalTokens != nil || !onlyUnpriced.Truncated || onlyUnpriced.UnpricedCalls != 1 {
		t.Fatalf("all-unpriced summary must keep nil TotalTokens: %+v", onlyUnpriced)
	}
}
