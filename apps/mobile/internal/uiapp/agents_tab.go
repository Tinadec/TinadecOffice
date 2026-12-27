package uiapp

import (
	"fmt"
	"strings"

	"github.com/egoist/mygo"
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
	safe := ui.Current().SafeArea()
	ui.Column().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
		pageHeader(pal, i18n.T("会话", "Sessions"), func() {
			ui.Row().Style(s.Direction(s.Horizontal), s.Gap(2)).Children(func() {
				iconPillButton(pal, mat, iconRefresh, i18n.T("刷新", "Refresh"), false, func() {
					go a.RefreshAll()
				})
				iconPillButton(pal, mat, iconPlus, i18n.T("新建会话", "New session"), false, func() {
					a.NewSessionSheetOpen.Set(true)
				})
			})
		})

		ui.Column().Style(
			s.Dynamic(func() s.Attr {
				in := safe.Get()
				return s.Padding(2, 16+in.Right, 10, 16+in.Left)
			}),
			s.Gap(8),
		).Children(func() {
			ui.TextInput(a.AgentsQuery).
				Placeholder(i18n.T("搜索项目或会话…", "Search projects or sessions…")).
				Search().
				Style(
					s.Width(s.Fill),
					s.Padding(10, 14),
					s.Background(pal.CardSolid),
					s.BorderWidth(1),
					s.BorderColor(pal.Border),
					s.Radius(12),
					s.FontSize(15),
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
						i18n.T("没有连接的工作区会话", "No workspace sessions"),
						i18n.T("配对电脑后，可按项目查看并直接进入任意 Agent 会话对话与审批。", "Pair a computer to chat directly inside workspace sessions grouped by project."),
						i18n.T("配对电脑", "Pair computer"),
						func() { a.PairSheetOpen.Set(true) },
					)
					return
				}
				q := strings.ToLower(strings.TrimSpace(a.AgentsQuery.Get()))
				hostFilter := a.AgentsHost.Get()

				// Group sessions cleanly by Project Folder (showing desktop project icon & color on the group header only).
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
					emptyState(pal, mat, iconProjFolder, i18n.T("没有匹配的会话", "No matching sessions"), i18n.T("清空搜索后再试，或点击右上角 + 新建会话。", "Clear search or tap + to start a new session."), "", nil)
					return
				}

				showHost := len(snap.Hosts) > 1
				ui.Column().Style(
					s.Width(s.Fill),
					s.Dynamic(func() s.Attr {
						in := safe.Get()
						return s.Padding(0, in.Right, 108+in.Bottom, in.Left)
					}),
				).Children(func() {
					for gi, g := range groups {
						renderProjectGroupHeader(pal, g, showHost, gi == 0)
						cardGroup(pal, mat, gi, func() {
							for i, r := range g.Rows {
								if i > 0 {
									insetDivider(pal, 34)
								}
								renderAgentRow(a, pal, r, false)
							}
						})
					}
				})
			})
	})
}

func renderProjectGroupHeader(pal MonetPalette, g *projectSessionGroup, showHost, first bool) {
	topPad := float32(20)
	if first {
		topPad = 8
	}
	iconCol := projectColorTint(pal, g.ProjectColor)
	ui.Row().Style(
		s.Direction(s.Horizontal),
		s.Align(s.Center),
		s.Width(s.Fill),
		s.Padding(topPad, 18, 8, 18),
		s.Gap(7),
	).Children(func() {
		ui.Icon(projectIconSVG(g.ProjectIcon)).Style(
			s.Width(16),
			s.Height(16),
			s.TextColor(iconCol),
			s.NoShrink(true),
		)
		ui.Text(g.ProjectName).Style(
			s.FontSize(15),
			s.FontWeight(s.Semibold),
			s.TextColor(pal.Text),
			s.MaxLines(1),
		)
		ui.Text(fmt.Sprintf("%d", len(g.Rows))).Style(
			s.FontSize(13),
			s.TextColor(pal.Subtle),
		)
		ui.Spacer()
		if showHost {
			ui.Text(g.HostName).Style(s.FontSize(12), s.TextColor(pal.Subtle))
		}
	})
}

// renderAgentRow renders one clean session row with NO per-session icon/avatar box;
// tapping opens the full-screen interactive Session Chat directly!
func renderAgentRow(a *store.AppState, pal MonetPalette, r store.AgentRow, showProject bool) {
	label := statusLabel(r.Session.Status)
	ui.Row().
		Style(
			s.Direction(s.Horizontal),
			s.Align(s.Center),
			s.Padding(13, 16),
			s.Gap(11),
			s.Cursor(s.CursorPointer),
			rowPressTransition(pal),
		).
		Role(ui.RoleButton).
		Label(r.Session.Title).
		Focusable().
		OnClick(func() {
			if a.HapticsEnabled.Peek() {
				mygo.Haptics.Light()
			}
			row := r
			go func() {
				if err := a.OpenAgentRow(row); err != nil {
					a.Post(func() { a.Toast.Set(err.Error()) })
				}
			}()
		}).
		Children(func() {
			ui.Box().Style(
				s.Width(8),
				s.Height(8),
				s.Radius(4),
				s.Background(statusDotColor(pal, r.Session.Status, false)),
				s.NoShrink(true),
			)
			ui.Column().Style(s.Grow(1), s.Gap(3)).Children(func() {
				ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(6)).Children(func() {
					ui.Text(r.Session.Title).Style(
						s.FontSize(16),
						s.FontWeight(s.Weight(500)),
						s.TextColor(pal.Text),
						s.MaxLines(1),
						s.Grow(1),
					)
					if r.Session.UpdatedAt != nil {
						ui.Text(r.Session.UpdatedAt.Format("15:04")).Style(
							s.FontSize(12),
							s.TextColor(pal.Subtle),
							s.NoShrink(true),
						)
					}
				})
				sub := label
				if r.Session.LastMessage != "" {
					if showProject && r.Session.ProjectName != "" {
						sub = r.Session.ProjectName + " · " + r.Session.LastMessage
					} else {
						sub = r.Session.LastMessage
					}
				} else if showProject && r.Session.ProjectName != "" {
					sub = r.Session.ProjectName + " · " + label
				}
				ui.Text(sub).Style(s.FontSize(14), s.TextColor(pal.Muted), s.MaxLines(1))
			})
			if r.Session.Status == "waiting_approval" {
				countPill(1, pal.NeedsYou, s.RGB(255, 255, 255))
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
