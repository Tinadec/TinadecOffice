package uiapp

import (
	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/tinadec/office-mobile/internal/i18n"
	"github.com/tinadec/office-mobile/internal/store"
)

func renderAutomationsTab(a *store.AppState, pal MonetPalette, mat MaterialMode) {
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
				pageHeader(pal, i18n.T("自动化", "Automations"), func() {
					iconPillButton(pal, mat, iconRefresh, i18n.T("刷新", "Refresh"), false, func() { go a.RefreshAll() })
				})

				snap := a.Snapshot.Get()
				if len(snap.Hosts) == 0 {
					emptyState(
						pal, mat, iconAutomations,
						i18n.T("定时调度伙伴任务", "Schedule companion work"),
						i18n.T("配对电脑后，可在此启停伙伴的定时任务或手动立即触发。", "Pair a computer to enable, pause, or manually trigger companion schedules."),
						i18n.T("配对电脑", "Pair computer"),
						func() { a.PairSheetOpen.Set(true) },
					)
					return
				}

				if len(snap.ScheduleRows) == 0 {
					emptyState(
						pal, mat, iconAutomations,
						i18n.T("还没有定时任务", "No schedules yet"),
						i18n.T("在桌面端给伙伴配置 schedule 后，这里会自动出现。", "Configure a companion schedule on desktop to manage it here."),
						"", nil,
					)
					return
				}

				sectionHeading(pal, i18n.T("定时任务", "Schedules"), len(snap.ScheduleRows), "", nil)
				cardGroup(pal, mat, 0, func() {
					for i, row := range snap.ScheduleRows {
						if i > 0 {
							insetDivider(pal, 16)
						}
						row := row
						enabledSig := ui.NewSignal(row.Schedule.Enabled)
						cronText := i18n.T("单次任务", "One-shot")
						if row.Schedule.CronExpression != nil && *row.Schedule.CronExpression != "" {
							cronText = *row.Schedule.CronExpression
						}
						ui.Column().Style(s.Padding(14, 16), s.Gap(8), rowPressTransition(pal)).Children(func() {
							ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(10)).Children(func() {
								ui.Column().Style(s.Grow(1), s.Gap(3)).Children(func() {
									ui.Text(row.Schedule.Title).Style(s.FontSize(16), s.FontWeight(s.Semibold), s.TextColor(pal.Text))
									sub := row.CompanionName + " · " + cronText
									ui.Text(sub).Style(s.FontSize(13), s.TextColor(pal.Muted))
								})
								orcaSwitch(pal, enabledSig, row.Schedule.Title)
							})
							ui.Watch(enabledSig.Get, func(on, _ bool) {
								if on != row.Schedule.Enabled {
									go a.ToggleSchedule(row, on)
								}
							})
							if row.Schedule.Prompt != "" {
								ui.Text(row.Schedule.Prompt).Style(s.FontSize(14), s.TextColor(pal.Muted), s.MaxLines(2))
							}
							ui.Row().Style(s.Direction(s.Horizontal), s.Gap(10), s.Align(s.Center)).Children(func() {
								actionButton(pal, i18n.T("立即执行", "Run now"), iconPlay, false, false, func() {
									if a.HapticsEnabled.Peek() {
										mygo.Haptics.Medium()
									}
									go a.TriggerSchedule(row)
								})
								if row.Schedule.LastRunAt != nil {
									ui.Text(i18n.T("上次 ", "Last ")+row.Schedule.LastRunAt.Format("01-02 15:04")).Style(s.FontSize(12), s.TextColor(pal.Subtle))
								}
							})
						})
					}
				})
			})
		})
}
