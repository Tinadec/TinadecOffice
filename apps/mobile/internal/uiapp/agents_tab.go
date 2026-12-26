package uiapp

import (
	"fmt"
	"strings"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/tinadec/office-mobile/internal/i18n"
	"github.com/tinadec/office-mobile/internal/store"
)

type projectSessionGroup struct {
	Key          string
	ProjectName  string
	ProjectIcon  string
	ProjectColor string
	HostName     string
	Rows         []store.AgentRow
}

func renderAgentsTab(a *store.AppState, pal MonetPalette, mat MaterialMode) {
	ui.Column().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
		pageHeader(pal, i18n.T("会话", "Agents"), func() {
			iconPillButton(pal, mat, iconRefresh, i18n.T("刷新", "Refresh"), false, func() {
				go a.RefreshAll()
			})
		})

		ui.Column().Style(s.Padding(0, 14, 8, 14), s.Gap(8)).Children(func() {
			ui.TextInput(a.AgentsQuery).
				Placeholder(i18n.T("搜索项目或会话…", "Search projects or sessions…")).
				Search().
				Style(
					s.Width(s.Fill),
					s.Padding(9, 12),
					s.Background(pal.CardSolid),
					s.BorderWidth(1),
					s.BorderColor(pal.Border),
					s.Radius(10),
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
						pal, mat, iconProjFolder,
						i18n.T("没有连接的工作区会话", "No agent sessions"),
						i18n.T("配对电脑后，可在这里按项目分类查看活跃 Agent 会话与待审批请求。", "Pair a computer to view sessions grouped by project folder."),
						i18n.T("配对电脑", "Pair computer"),
						func() { a.PairSheetOpen.Set(true) },
					)
					return
				}
				q := strings.ToLower(strings.TrimSpace(a.AgentsQuery.Get()))
				hostFilter := a.AgentsHost.Get()

				// Group sessions cleanly by Project Folder (preserving desktop project icon & color).
				var groups []*projectSessionGroup
				groupByKey := make(map[string]*projectSessionGroup)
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
					projName := strings.TrimSpace(r.Session.ProjectName)
					if projName == "" {
						projName = i18n.T("未分类项目", "Workspace")
					}
					gKey := r.HostID + "::" + projName
					g, ok := groupByKey[gKey]
					if !ok {
						g = &projectSessionGroup{
							Key:          gKey,
							ProjectName:  projName,
							ProjectIcon:  r.ProjectIcon,
							ProjectColor: r.ProjectColor,
							HostName:     r.HostName,
						}
						groupByKey[gKey] = g
						groups = append(groups, g)
					}
					g.Rows = append(g.Rows, r)
				}

				if len(groups) == 0 {
					emptyState(pal, mat, iconProjFolder, i18n.T("没有匹配的会话", "No matching sessions"), i18n.T("清空搜索后再试。", "Clear search to view all sessions."), "", nil)
					return
				}

				showHost := len(snap.Hosts) > 1
				for gi, g := range groups {
					renderProjectGroupHeader(pal, g, showHost)
					cardGroup(pal, mat, gi, func() {
						for i, r := range g.Rows {
							if i > 0 {
								ui.Box().Style(s.Height(1), s.Margin(0, 14), s.Background(pal.Border))
							}
							renderAgentRow(a, pal, r, false)
						}
					})
				}
				ui.Box().Style(s.Height(114))
			})
	})
}

func renderProjectGroupHeader(pal MonetPalette, g *projectSessionGroup, showHost bool) {
	iconCol := projectColorTint(pal, g.ProjectColor)
	ui.Row().Style(
		s.Direction(s.Horizontal),
		s.Align(s.Center),
		s.Width(s.Fill),
		s.Padding(14, 16, 6, 16),
		s.Gap(7),
	).Children(func() {
		ui.Icon(projectIconSVG(g.ProjectIcon)).Style(
			s.Width(15),
			s.Height(15),
			s.TextColor(iconCol),
			s.NoShrink(true),
		)
		ui.Text(g.ProjectName).Style(
			s.FontSize(12),
			s.FontWeight(s.Semibold),
			s.TextColor(pal.Text),
			s.MaxLines(1),
		)
		ui.Text(fmt.Sprintf("%d", len(g.Rows))).Style(
			s.FontSize(11),
			s.TextColor(pal.Subtle),
		)
		ui.Spacer()
		if showHost {
			ui.Text(g.HostName).Style(s.FontSize(11), s.TextColor(pal.Subtle))
		}
	})
}

// renderAgentRow renders one clean session item with NO per-session icon/avatar box —
// just a subtle status dot, title, and concise metadata line (matching TinadecOffice desktop).
func renderAgentRow(a *store.AppState, pal MonetPalette, r store.AgentRow, showProject bool) {
	label := statusLabel(r.Session.Status)
	ui.Row().
		Style(
			s.Direction(s.Horizontal),
			s.Align(s.Center),
			s.Padding(11, 14),
			s.Gap(10),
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
			ui.Box().Style(
				s.Width(7),
				s.Height(7),
				s.Radius(4),
				s.Background(statusDotColor(pal, r.Session.Status, false)),
				s.NoShrink(true),
			)
			ui.Column().Style(s.Grow(1), s.Gap(2)).Children(func() {
				ui.Text(r.Session.Title).Style(s.FontSize(14), s.FontWeight(s.Weight(500)), s.TextColor(pal.Text), s.MaxLines(1))
				sub := label
				if showProject && r.Session.ProjectName != "" {
					sub = r.Session.ProjectName + " · " + label
				}
				if r.Session.LastMessage != "" {
					if showProject && r.Session.ProjectName != "" {
						sub = r.Session.ProjectName + " · " + r.Session.LastMessage
					} else {
						sub = r.Session.LastMessage
					}
				}
				ui.Text(sub).Style(s.FontSize(12), s.TextColor(pal.Muted), s.MaxLines(1))
			})
			if r.Session.Status == "waiting_approval" {
				countPill(1, pal.Warning, s.RGB(18, 18, 20))
			} else {
				ui.Icon(iconChevronRight).Style(s.Width(15), s.Height(15), s.TextColor(pal.Subtle))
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
