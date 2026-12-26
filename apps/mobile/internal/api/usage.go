package api

import (
	"context"
	"net/http"
	"sort"
	"strconv"
	"time"
)

// ModelInvocation mirrors TinadecCore /api/v1/model-invocations rows.
// Absent tokens remain nil (NEVER coerced to 0), matching apps/desktop/src/lib/modelUsage.ts.
type ModelInvocation struct {
	ID                 string     `json:"id"`
	Model              *string    `json:"model"`
	ProviderInstanceID string     `json:"provider_instance_id"`
	ProviderName       string     `json:"provider_name,omitempty"`
	InputTokens        *int64     `json:"input_tokens"`
	OutputTokens       *int64     `json:"output_tokens"`
	TotalTokens        *int64     `json:"total_tokens"`
	CreatedAt          *time.Time `json:"created_at,omitempty"`
}

// ModelInvocationPage mirrors GET /api/v1/model-invocations paged output.
type ModelInvocationPage struct {
	Items      []ModelInvocation `json:"items"`
	NextCursor *string           `json:"next_cursor,omitempty"`
}

// ModelUsageGroup mirrors ModelUsageGroup in apps/desktop/src/lib/modelUsage.ts.
type ModelUsageGroup struct {
	Key           string
	Model         string
	ProviderID    string
	ProviderName  string
	Calls         int
	InputTokens   *int64
	OutputTokens  *int64
	TotalTokens   *int64
	UnpricedCalls int
}

// ModelUsageSummary mirrors ModelUsageSummary in apps/desktop/src/lib/modelUsage.ts.
type ModelUsageSummary struct {
	Groups        []ModelUsageGroup
	Calls         int
	TotalTokens   *int64
	UnpricedCalls int
	Truncated     bool
}

func sumNullableInt64(vals []*int64) *int64 {
	var total int64
	any := false
	for _, v := range vals {
		if v != nil {
			total += *v
			any = true
		}
	}
	if !any {
		return nil
	}
	return &total
}

// SummarizeModelInvocations groups invocations by (model, provider_instance_id)
// without fabricating 0 for calls whose provider omitted token usage.
func SummarizeModelInvocations(rows []ModelInvocation, truncated bool) ModelUsageSummary {
	type bucket struct {
		model        string
		providerID   string
		providerName string
		rows         []ModelInvocation
	}
	byKey := make(map[string]*bucket)
	for _, r := range rows {
		m := StringOr(r.Model, "unknown")
		key := m + "\x00" + r.ProviderInstanceID
		b, ok := byKey[key]
		if !ok {
			pName := r.ProviderName
			if pName == "" {
				pName = r.ProviderInstanceID
			}
			b = &bucket{model: m, providerID: r.ProviderInstanceID, providerName: pName}
			byKey[key] = b
		}
		b.rows = append(b.rows, r)
	}

	groups := make([]ModelUsageGroup, 0, len(byKey))
	var allTotals []*int64
	unpricedTotal := 0

	for key, b := range byKey {
		inVals := make([]*int64, 0, len(b.rows))
		outVals := make([]*int64, 0, len(b.rows))
		totVals := make([]*int64, 0, len(b.rows))
		unpriced := 0
		for _, r := range b.rows {
			inVals = append(inVals, r.InputTokens)
			outVals = append(outVals, r.OutputTokens)
			totVals = append(totVals, r.TotalTokens)
			if r.TotalTokens == nil {
				unpriced++
			}
		}
		tot := sumNullableInt64(totVals)
		allTotals = append(allTotals, tot)
		unpricedTotal += unpriced
		groups = append(groups, ModelUsageGroup{
			Key:           key,
			Model:         b.model,
			ProviderID:    b.providerID,
			ProviderName:  b.providerName,
			Calls:         len(b.rows),
			InputTokens:   sumNullableInt64(inVals),
			OutputTokens:  sumNullableInt64(outVals),
			TotalTokens:   tot,
			UnpricedCalls: unpriced,
		})
	}

	sort.SliceStable(groups, func(i, j int) bool {
		ti := int64(-1)
		if groups[i].TotalTokens != nil {
			ti = *groups[i].TotalTokens
		}
		tj := int64(-1)
		if groups[j].TotalTokens != nil {
			tj = *groups[j].TotalTokens
		}
		if ti != tj {
			return ti > tj
		}
		return groups[i].Calls > groups[j].Calls
	})

	return ModelUsageSummary{
		Groups:        groups,
		Calls:         len(rows),
		TotalTokens:   sumNullableInt64(allTotals),
		UnpricedCalls: unpricedTotal,
		Truncated:     truncated,
	}
}

// ListModelInvocations fetches recent model invocation records from TinadecCore /api/v1/model-invocations.
func (c *Client) ListModelInvocations(ctx context.Context, limit int) (ModelInvocationPage, error) {
	if limit <= 0 {
		limit = 200
	}
	var out ModelInvocationPage
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/model-invocations?limit="+strconv.Itoa(limit), nil, nil, &out)
	return out, err
}
