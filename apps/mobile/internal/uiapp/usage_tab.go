package uiapp

import (
	"fmt"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/tinadec/office-mobile/internal/i18n"
	"github.com/tinadec/office-mobile/internal/store"
)

func renderUsageTab(a *store.AppState, pal MonetPalette, mat MaterialMode) {
	safe := ui.Current().SafeArea()
	ui.ScrollView().
		Style(s.Width(s.Fill), s.Height(s.Fill)).
		PullToRefresh(a.Refreshing, func() { go a.RefreshAll() }).
		Children(func() {
			ui.Column().Style(
				s.Width(s.Fill),
				s.Dynamic(func() s.Attr {
					in := safe.Get()
					return s.Padding(0, in.Right, 114+in.Bottom, in.Left)
				}),
			).Children(func() {
				pageHeader(pal, i18n.T("用量", "Usage"), func() {
					ui.Row().Style(s.Direction(s.Horizontal), s.Gap(8)).Children(func() {
						iconPillButton(pal, mat, iconRefresh, i18n.T("刷新", "Refresh"), false, func() { go a.RefreshAll() })
					})
				})

				snap := a.Snapshot.Get()
				if len(snap.Hosts) == 0 {
					emptyState(
						pal, mat, iconUsage,
						i18n.T("暂无用量数据", "No usage data"),
						i18n.T("配对电脑后，可在此查看跨主机调用统计（对接 Core /api/v1/model-invocations）与配额窗口。", "Pair a computer to inspect real Core /api/v1/model-invocations summaries and quota windows."),
						i18n.T("配对电脑", "Pair computer"),
						func() { a.PairSheetOpen.Set(true) },
					)
					return
				}

				selectedHost := a.UsageHost.Get()
				if selectedHost == "" && len(snap.Hosts) > 0 {
					selectedHost = snap.Hosts[0].ID
				}
				st := snap.HostStates[selectedHost]

				// Cross-host + invocation totals strip.
				callsStr := "0"
				tokensStr := i18n.T("未上报", "Unreported")
				if st != nil && st.UsageSummary.Calls > 0 {
					callsStr = fmt.Sprintf("%d", st.UsageSummary.Calls)
					if st.UsageSummary.TotalTokens != nil {
						tokensStr = fmt.Sprintf("%dk", *st.UsageSummary.TotalTokens/1000)
					}
				}
				ui.Row().Style(s.Direction(s.Horizontal), s.Gap(10), s.Padding(4, 16, 4, 16)).Children(func() {
					statCard(pal, mat, 0, fmt.Sprintf("%d/%d", snap.ConnectedHosts, len(snap.Hosts)), i18n.T("在线主机", "Online"))
					statCard(pal, mat, 1, callsStr, i18n.T("模型调用", "Calls"))
					statCard(pal, mat, 2, tokensStr, i18n.T("累计 Token", "Tokens"))
				})

				if len(snap.Hosts) > 1 {
					ui.Row().Style(s.Direction(s.Horizontal), s.Gap(8), s.Padding(10, 14, 0, 14), s.Wrap(true)).Children(func() {
						for _, h := range snap.Hosts {
							h := h
							tagChip(pal, h.Name, h.ID == selectedHost, func() { a.UsageHost.Set(h.ID) })
						}
					})
				}

				if st == nil {
					return
				}

				// 1. Real TinadecCore /api/v1/model-invocations summary (honest unreported != 0).
				if len(st.UsageSummary.Groups) > 0 {
					sectionHeading(pal, i18n.T("真实调用汇总 · ", "Model invocations · ")+st.Record.Name, st.UsageSummary.Calls, "", nil)
					cardGroup(pal, mat, 1, func() {
						for i, g := range st.UsageSummary.Groups {
							if i > 0 {
								ui.Box().Style(s.Height(1), s.Margin(0, 14), s.Background(pal.Border))
							}
							tokText := i18n.T("未上报 token", "Tokens unreported")
							if g.TotalTokens != nil {
								inK := int64(0)
								outK := int64(0)
								if g.InputTokens != nil {
									inK = *g.InputTokens / 1000
								}
								if g.OutputTokens != nil {
									outK = *g.OutputTokens / 1000
								}
								tokText = fmt.Sprintf("%dk (%dk in / %dk out)", *g.TotalTokens/1000, inK, outK)
							}
							ui.Column().Style(s.Padding(12, 14), s.Gap(3)).Children(func() {
								ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(8)).Children(func() {
									ui.Text(g.Model).Style(s.FontSize(14), s.FontWeight(s.Semibold), s.TextColor(pal.Text), s.Grow(1), s.MaxLines(1))
									ui.Text(fmt.Sprintf("%d %s", g.Calls, i18n.T("次", "calls"))).Style(s.FontSize(12), s.FontWeight(s.Semibold), s.TextColor(pal.Primary))
								})
								ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(8)).Children(func() {
									ui.Text(g.ProviderName).Style(s.FontSize(11), s.TextColor(pal.Subtle), s.Grow(1))
									ui.Text(tokText).Style(s.FontSize(11), s.TextColor(pal.Muted))
								})
							})
						}
						if st.UsageSummary.UnpricedCalls > 0 {
							ui.Box().Style(s.Height(1), s.Margin(0, 14), s.Background(pal.Border))
							ui.Text(fmt.Sprintf(i18n.T("注：有 %d 次调用未返回 token 统计，已如实标注为未上报，不按 0 计。", "Note: %d call(s) reported no token usage and are not counted as 0."), st.UsageSummary.UnpricedCalls)).Style(
								s.FontSize(11), s.TextColor(pal.Subtle), s.Padding(8, 14, 10, 14),
							)
						}
					})
				}

				// 2. Provider quota windows (respecting Settings -> Appearance -> Used vs Remaining).
				if len(st.Usage) > 0 {
					showRemaining := a.UsageDisplay.Get() == "remaining"
					aside := i18n.T("显示已用", "Used")
					if showRemaining {
						aside = i18n.T("显示剩余", "Remaining")
					}
					sectionHeading(pal, i18n.T("配额窗口 · ", "Quota windows · ")+st.Record.Name, len(st.Usage), aside, func() {
						if showRemaining {
							a.UsageDisplay.Set("used")
						} else {
							a.UsageDisplay.Set("remaining")
						}
					})
					cardGroup(pal, mat, 2, func() {
						for i, w := range st.Usage {
							if i > 0 {
								ui.Box().Style(s.Height(1), s.Margin(0, 14), s.Background(pal.Border))
							}
							pct := w.PercentUsed
							if pct < 0 {
								pct = 0
							}
							if pct > 100 {
								pct = 100
							}
							displayPct := pct
							pctLabel := fmt.Sprintf("%.0f%% %s", pct, i18n.T("已用", "used"))
							if showRemaining {
								displayPct = 100 - pct
								pctLabel = fmt.Sprintf("%.0f%% %s", displayPct, i18n.T("剩余", "left"))
							}
							barColor := pal.Primary
							if pct >= 85 {
								barColor = pal.Danger
							} else if pct >= 65 {
								barColor = pal.Warning
							}
							ui.Column().Style(s.Padding(14), s.Gap(8)).Children(func() {
								ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(8)).Children(func() {
									ui.Text(w.Provider).Style(s.FontSize(15), s.FontWeight(s.Bold), s.TextColor(pal.Text), s.Grow(1))
									ui.Text(pctLabel).Style(s.FontSize(13), s.FontWeight(s.Bold), s.TextColor(barColor))
								})
								renderAnimatedProgressBar(pal, displayPct, barColor)
								ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(8)).Children(func() {
									ui.Text(fmt.Sprintf("%s · %dk / %dk", w.Label, w.UsedTokens/1000, w.LimitTokens/1000)).Style(s.FontSize(12), s.TextColor(pal.Muted), s.Grow(1))
									ui.Text(w.ResetSummary).Style(s.FontSize(11), s.TextColor(pal.Subtle))
								})
							})
						}
					})
				}
			})
		})
}

func statCard(pal MonetPalette, mat MaterialMode, index int, val, label string) {
	el := ui.Column().Style(
		s.Grow(1),
		s.Padding(14),
		s.Gap(4),
		s.Radius(16),
		cardEnterTransition(index),
	)
	if mat == MaterialSolid {
		el.Style(s.Background(pal.CardSolid))
	} else {
		el.Style(s.Background(pal.Card))
	}
	if !pal.Dark {
		el.Style(s.BorderWidth(1), s.BorderColor(pal.Border))
	}
	el.Children(func() {
		ui.Text(val).Style(s.FontSize(22), s.FontWeight(s.Semibold), s.TextColor(pal.Text))
		ui.Text(label).Style(s.FontSize(12), s.TextColor(pal.Muted), s.MaxLines(1))
	})
}
