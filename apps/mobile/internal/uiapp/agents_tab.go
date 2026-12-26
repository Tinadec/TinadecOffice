package uiapp

import (
	"strings"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/tinadec/office-mobile/internal/i18n"
	"github.com/tinadec/office-mobile/internal/store"
)

func renderAgentsTab(a *store.AppState, pal MonetPalette, mat MaterialMode) {
	ui.Column().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
		pageHeader(pal, i18n.T("会话", "Agents"), func() {
			iconPillButton(pal, mat, iconRefresh, i18n.T("刷新", "Refresh"), false, func() {
				go a.RefreshAll()
			})
		})

		ui.Column().Style(s.Padding(0, 14, 8, 14), s.Gap(8)).Children(func() {
			ui.TextInput(a.AgentsQuery).
				Placeholder(i18n.T("搜索工作区或会话…", "Search workspaces or sessions…")).
				Search().
				Style(
					s.Width(s.Fill),
					s.Padding(10, 12),
					s.Background(pal.Card),
					s.BorderWidth(1),
					s.BorderColor(pal.Border),
					s.Radius(14),
					s.TextColor(pal.Text),
				)
			snap := a.Snapshot.Get()
			if len(snap.Hosts) > 1 {
				picked := a.AgentsHost.Get()
				ui.Row().Style(s.Direction(s.Horizontal), s.Gap(8), s.Wrap(true)).Children(func() {
					tagChip(pal, i18n.T("全部电脑", "All hosts"), picked == "", func() { a.AgentsHost.Set("") })
					for _, h := range snap.Hosts {
						h := h
						tagChip(pal, h.Name, picked == h.ID, func() { a.AgentsHost.Set(h.ID) })
					}
				})
			}
		})

		ui.ScrollView().
			Style(s.Width(s.Fill), s.Grow(1)).
			PullToRefresh(a.Refreshing, func() { go a.RefreshAll() }).
			Children(func() {
				snap := a.Snapshot.Get()
				if len(snap.Hosts) == 0 {
					emptyState(
						pal, mat, iconAgents,
						i18n.T("没有连接的工作区会话", "No agent sessions"),
						i18n.T("配对电脑后，可在这里按状态查看活跃 Agent 会话与待审批请求。", "Pair a computer to track active agent runs and pending approvals here."),
						i18n.T("配对电脑", "Pair computer"),
						func() { a.PairSheetOpen.Set(true) },
					)
					return
				}
				q := strings.ToLower(strings.TrimSpace(a.AgentsQuery.Get()))
				hostFilter := a.AgentsHost.Get()
				var rows []store.AgentRow
				for _, r := range snap.AgentRows {
					if hostFilter != "" && r.HostID != hostFilter {
						continue
					}
					if q != "" {
						hay := strings.ToLower(r.Session.Title + " " + r.Session.ProjectName + " " + r.Session.LastMessage)
						if !strings.Contains(hay, q) {
							continue
						}
					}
					rows = append(rows, r)
				}
				if len(rows) == 0 {
					emptyState(pal, mat, iconAgents, i18n.T("没有匹配的会话", "No matching sessions"), i18n.T("清空搜索后再试。", "Clear search to view all sessions."), "", nil)
					return
				}
				sectionHeading(pal, i18n.T("跨主机 Agent 会话", "Sessions across hosts"), len(rows), "", nil)
				cardGroup(pal, mat, 0, func() {
					for i, r := range rows {
						if i > 0 {
							rowDivider(pal)
						}
						renderAgentRow(a, pal, r)
					}
				})
				ui.Box().Style(s.Height(114))
			})
	})
}

func renderAgentRow(a *store.AppState, pal MonetPalette, r store.AgentRow) {
	label := statusLabel(r.Session.Status)
	ui.Row().
		Style(
			s.Direction(s.Horizontal),
			s.Align(s.Center),
			s.Padding(12, 14),
			s.Gap(12),
			s.Cursor(s.CursorPointer),
			rowPressTransition(pal),
		).
		Role(ui.RoleButton).
		Label(r.Session.Title).
		Focusable().
		OnClick(func() {
			row := r
			a.SelectedAgent.Set(&row)
			a.SessionSheetOpen.Set(true)
		}).
		Children(func() {
			avatarBadge(pal, r.Session.ProjectName, r.Session.Status, 40, false)
			ui.Column().Style(s.Grow(1), s.Gap(2)).Children(func() {
				ui.Text(r.Session.Title).Style(s.FontSize(14), s.FontWeight(s.Semibold), s.TextColor(pal.Text), s.MaxLines(1))
				sub := r.Session.ProjectName + " · " + label
				if r.Session.LastMessage != "" {
					sub = r.Session.LastMessage
				}
				ui.Text(sub).Style(s.FontSize(12), s.TextColor(pal.Muted), s.MaxLines(1))
			})
			if r.Session.Status == "waiting_approval" {
				countPill(1, pal.Warning, s.RGB(18, 18, 20))
			} else {
				ui.Icon(iconChevronRight).Style(s.Width(16), s.Height(16), s.TextColor(pal.Subtle))
			}
		})
}

func statusLabel(status string) string {
	switch status {
	case "waiting_approval":
		return i18n.T("待审批", "Needs approval")
	case "running":
		return i18n.T("运行中", "Running")
	case "failed":
		return i18n.T("失败", "Failed")
	case "completed":
		return i18n.T("已完成", "Done")
	default:
		return i18n.T("空闲", "Idle")
	}
}
