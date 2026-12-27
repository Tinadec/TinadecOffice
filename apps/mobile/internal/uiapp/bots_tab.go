package uiapp

import (
	"strings"

	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/tinadec/office-mobile/internal/i18n"
	"github.com/tinadec/office-mobile/internal/store"
)

func renderBotsTab(a *store.AppState, pal MonetPalette, mat MaterialMode) {
	safe := ui.Current().SafeArea()
	ui.Column().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
		pageHeader(pal, i18n.T("伙伴", "Bots"), func() {
			ui.Row().Style(s.Direction(s.Horizontal), s.Gap(2)).Children(func() {
				iconPillButton(pal, mat, iconUsers, i18n.T("新建群聊", "New group"), false, func() {
					a.NewGroupSheetOpen.Set(true)
				})
				iconPillButton(pal, mat, iconPlus, i18n.T("新建伙伴", "New bot"), false, func() {
					a.NewBotSheetOpen.Set(true)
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
			ui.TextInput(a.BotsQuery).
				Placeholder(i18n.T("搜索伙伴或群聊…", "Search bots or groups…")).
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
			cur := a.BotsFilter.Get()
			ui.Row().Style(s.Direction(s.Horizontal), s.Gap(8), s.Wrap(true)).Children(func() {
				tagChip(pal, i18n.T("全部", "All"), cur == "all", func() { a.BotsFilter.Set("all") })
				tagChip(pal, i18n.T("伙伴", "Bots"), cur == "bots", func() { a.BotsFilter.Set("bots") })
				tagChip(pal, i18n.T("群聊", "Groups"), cur == "groups", func() { a.BotsFilter.Set("groups") })
				tagChip(pal, i18n.T("待处理", "Needs you"), cur == "needs_you", func() { a.BotsFilter.Set("needs_you") })
			})
		})

		ui.ScrollView().
			Style(s.Width(s.Fill), s.Grow(1)).
			PullToRefresh(a.Refreshing, func() { go a.RefreshAll() }).
			Children(func() {
				snap := a.Snapshot.Get()
				query := strings.ToLower(strings.TrimSpace(a.BotsQuery.Get()))
				filter := a.BotsFilter.Get()

				if len(snap.Hosts) == 0 {
					emptyState(
						pal, mat, iconBots,
						i18n.T("还没有伙伴", "No bots yet"),
						i18n.T("配对电脑后，所有伙伴与群聊都会汇集到这里，待你处理的排在最前。", "Pair a computer to see all companions and groups across hosts, with needs-you items pinned first."),
						i18n.T("配对电脑", "Pair computer"),
						func() { a.PairSheetOpen.Set(true) },
					)
					return
				}

				var filtered []store.BotRow
				for _, row := range snap.BotRows {
					if filter == "bots" && row.Kind != "bot" {
						continue
					}
					if filter == "groups" && row.Kind != "group" {
						continue
					}
					if filter == "needs_you" && row.NeedsYou == 0 {
						continue
					}
					if query != "" {
						hay := strings.ToLower(row.Title + " " + row.Subtitle + " " + row.HostName)
						if !strings.Contains(hay, query) {
							continue
						}
					}
					filtered = append(filtered, row)
				}

				if len(filtered) == 0 {
					emptyState(
						pal, mat, iconBots,
						i18n.T("没有匹配的伙伴", "No matching bots"),
						i18n.T("试试清空搜索或切换筛选条件。", "Try clearing search or changing the filter."),
						i18n.T("清除筛选", "Clear filters"),
						func() {
							a.BotsQuery.Set("")
							a.BotsFilter.Set("all")
						},
					)
					return
				}

				ui.Column().Style(
					s.Width(s.Fill),
					s.Dynamic(func() s.Attr {
						in := safe.Get()
						return s.Padding(0, in.Right, 108+in.Bottom, in.Left)
					}),
				).Children(func() {
					cardGroup(pal, mat, 0, func() {
						for i, row := range filtered {
							if i > 0 {
								rowDivider(pal)
							}
							renderBotListRow(a, pal, row)
						}
					})
				})
			})
	})
}

func renderBotListRow(a *store.AppState, pal MonetPalette, row store.BotRow) {
	ui.Row().
		Style(
			s.Direction(s.Horizontal),
			s.Align(s.Center),
			s.Padding(13, 16),
			s.Gap(12),
			s.Width(s.Fill),
			s.Cursor(s.CursorPointer),
			rowPressTransition(pal),
		).
		Role(ui.RoleButton).
		Label(row.Title).
		Focusable().
		OnClick(func() {
			if a.HapticsEnabled.Peek() {
				mygo.Haptics.Light()
			}
			go func() {
				if err := a.OpenBotRow(row); err != nil {
					a.Post(func() { a.Toast.Set(err.Error()) })
				}
			}()
		}).
		Children(func() {
			if row.Kind == "group" {
				imgs := make([]ui.ImageSource, 0, len(row.MemberAvatars))
				for _, av := range row.MemberAvatars {
					imgs = append(imgs, a.AvatarImageFor(row.HostID, av))
				}
				companionFaceStack(pal, imgs, row.MemberAvatars, row.MemberNames, 46)
			} else {
				img := a.AvatarImageFor(row.HostID, row.Avatar)
				companionAvatar(pal, img, row.Avatar, row.CompanionID, row.Title, row.Activity, 46, row.Offline)
			}
			ui.Column().Style(s.Grow(1), s.Gap(3)).Children(func() {
				ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(8)).Children(func() {
					ui.Text(row.Title).Style(
						s.FontSize(16),
						s.FontWeight(s.Semibold),
						s.TextColor(pal.Text),
						s.MaxLines(1),
						s.Grow(1),
					)
					if !row.LastAt.IsZero() {
						ui.Text(row.LastAt.Format("15:04")).Style(s.FontSize(12), s.TextColor(pal.Subtle), s.NoShrink(true))
					}
				})
				ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(8)).Children(func() {
					ui.Text(row.Subtitle).Style(
						s.FontSize(14),
						s.TextColor(pal.Muted),
						s.MaxLines(1),
						s.Grow(1),
					)
					if row.NeedsYou > 0 {
						countPill(row.NeedsYou, pal.CountBadge, s.RGB(255, 255, 255))
					}
				})
			})
		})
}
