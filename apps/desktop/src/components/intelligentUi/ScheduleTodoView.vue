<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { CalendarClock, Check } from '@lucide/vue'
import {
  createUiActionEvent,
  type ScheduleTodoCardProps,
  type ScheduleTodoItem,
  type UiActionEvent,
} from '@/lib/intelligentUi'

const props = withDefaults(
  defineProps<{
    specId: string
    componentId: string
    propsData: ScheduleTodoCardProps
    compact?: boolean
    interactive?: boolean
  }>(),
  {
    compact: false,
    interactive: true,
  },
)

const emit = defineEmits<{
  'ui-action': [event: UiActionEvent]
}>()

const doneOverrides = ref<Record<string, boolean>>({})

watch(
  () => props.propsData.items,
  () => {
    doneOverrides.value = {}
  },
)

function isDone(item: ScheduleTodoItem): boolean {
  if (item.id in doneOverrides.value) return Boolean(doneOverrides.value[item.id])
  return Boolean(item.done || item.status === 'done')
}

const completedCount = computed(
  () => props.propsData.items.filter((item) => isDone(item)).length,
)

function toggleItem(item: ScheduleTodoItem) {
  if (!props.interactive) return
  const nextDone = !isDone(item)
  doneOverrides.value = {
    ...doneOverrides.value,
    [item.id]: nextDone,
  }
  emit(
    'ui-action',
    createUiActionEvent({
      specId: props.specId,
      componentId: props.componentId,
      actionId: props.propsData.actionId ?? 'schedule.toggle',
      payload: {
        itemId: item.id,
        title: item.title,
        done: nextDone,
      },
    }),
  )
}
</script>

<template>
  <section class="iui-schedule-card" :class="{ 'is-compact': compact }">
    <header class="iui-schedule-header">
      <div class="iui-schedule-heading">
        <CalendarClock :size="14" class="iui-schedule-icon" aria-hidden="true" />
        <div class="iui-schedule-titles">
          <span class="iui-schedule-title">{{ propsData.title }}</span>
          <span v-if="propsData.subtitle" class="iui-schedule-subtitle">{{ propsData.subtitle }}</span>
        </div>
      </div>
      <div class="iui-schedule-meta">
        <span v-if="propsData.scheduleLabel" class="iui-schedule-chip">
          {{ propsData.scheduleLabel }}
        </span>
        <span class="iui-schedule-progress">
          {{ completedCount }}/{{ propsData.items.length }}
        </span>
      </div>
    </header>

    <ul class="iui-schedule-list">
      <li
        v-for="item in propsData.items"
        :key="item.id"
        class="iui-schedule-row"
        :class="{ 'is-done': isDone(item) }"
      >
        <button
          type="button"
          class="iui-todo-check"
          :class="{ 'is-checked': isDone(item) }"
          :aria-pressed="isDone(item)"
          :aria-label="`Toggle ${item.title}`"
          :disabled="!interactive"
          @click="toggleItem(item)"
        >
          <Check v-if="isDone(item)" :size="11" aria-hidden="true" />
        </button>

        <div class="iui-todo-body">
          <span class="iui-todo-title">{{ item.title }}</span>
          <div v-if="item.time || item.due || item.assignee || item.tag" class="iui-todo-meta">
            <span v-if="item.time" class="iui-todo-time">{{ item.time }}</span>
            <span v-if="item.due" class="iui-todo-due">{{ item.due }}</span>
            <span v-if="item.assignee" class="iui-todo-assignee">{{ item.assignee }}</span>
            <span v-if="item.tag" class="iui-todo-tag">{{ item.tag }}</span>
          </div>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.iui-schedule-card {
  display: flex;
  flex-direction: column;
  border-radius: var(--radius-island, 12px);
  border: 1px solid var(--border-card, var(--border-default));
  background: var(--surface-section, var(--bg-secondary));
  overflow: hidden;
  min-width: 0;
}

.iui-schedule-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border-muted, var(--border-default));
  background: var(--surface-raised, var(--bg-primary));
}

.iui-schedule-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.iui-schedule-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}

.iui-schedule-titles {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.iui-schedule-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.iui-schedule-subtitle {
  font-size: 11px;
  color: var(--text-muted);
}

.iui-schedule-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.iui-schedule-chip {
  font-size: 10.5px;
  color: var(--text-secondary);
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid var(--border-muted, var(--border-default));
  background: var(--bg-tertiary, var(--bg-secondary));
}

.iui-schedule-progress {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.iui-schedule-list {
  list-style: none;
  margin: 0;
  padding: 4px 0;
}

.iui-schedule-row {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 7px 12px;
  border-bottom: 1px solid var(--border-muted, transparent);
}

.iui-schedule-row:last-child {
  border-bottom: none;
}

.iui-todo-check {
  width: 17px;
  height: 17px;
  margin-top: 1px;
  border-radius: 5px;
  border: 1px solid var(--border-default);
  background: var(--surface-raised, var(--bg-primary));
  color: var(--text-on-primary, #ffffff);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 140ms ease, border-color 140ms ease;
}

.iui-todo-check.is-checked {
  background: var(--bg-primary-button, var(--accent-primary));
  border-color: var(--bg-primary-button, var(--accent-primary));
}

.iui-todo-body {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1;
}

.iui-todo-title {
  font-size: 12.5px;
  color: var(--text-primary);
  line-height: 1.4;
}

.iui-schedule-row.is-done .iui-todo-title {
  color: var(--text-muted);
  text-decoration: line-through;
}

.iui-todo-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
}

.iui-todo-time,
.iui-todo-due {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

.iui-todo-tag {
  padding: 0 5px;
  border-radius: 4px;
  background: var(--bg-tertiary, var(--bg-secondary));
  border: 1px solid var(--border-muted, var(--border-default));
  color: var(--text-secondary);
}
</style>
