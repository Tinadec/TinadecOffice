<script setup lang="ts">
import type { ComparisonTableProps } from '@/lib/intelligentUi'

defineProps<{
  propsData: ComparisonTableProps
  compact?: boolean
}>()
</script>

<template>
  <section class="iui-table-card" :class="{ 'is-compact': compact || propsData.compact }">
    <header v-if="propsData.title || propsData.caption" class="iui-table-header">
      <span v-if="propsData.title" class="iui-table-title">{{ propsData.title }}</span>
      <span v-if="propsData.caption" class="iui-table-caption">{{ propsData.caption }}</span>
    </header>

    <div class="iui-table-scroll">
      <table class="iui-table">
        <thead>
          <tr>
            <th
              v-for="col in propsData.columns"
              :key="col.key"
              :class="[`align-${col.align ?? 'left'}`, { 'is-highlight': col.highlight }]"
            >
              {{ col.label }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in propsData.rows" :key="row.id">
            <td
              v-for="col in propsData.columns"
              :key="col.key"
              :class="[`align-${col.align ?? 'left'}`, { 'is-highlight': col.highlight }]"
            >
              {{ row.cells[col.key] ?? '' }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.iui-table-card {
  display: flex;
  flex-direction: column;
  border-radius: var(--radius-island, 12px);
  border: 1px solid var(--border-card, var(--border-default));
  background: var(--surface-section, var(--bg-secondary));
  overflow: hidden;
  min-width: 0;
}

.iui-table-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 12px;
  border-bottom: 1px solid var(--border-muted, var(--border-default));
  background: var(--surface-raised, var(--bg-primary));
}

.iui-table-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.iui-table-caption {
  font-size: 11.5px;
  color: var(--text-muted);
}

.iui-table-scroll {
  overflow-x: auto;
}

.iui-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}

.iui-table th {
  padding: 8px 12px;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--text-muted);
  border-bottom: 1px solid var(--border-muted, var(--border-default));
  background: var(--surface-section, var(--bg-secondary));
  white-space: nowrap;
}

.iui-table td {
  padding: 9px 12px;
  color: var(--text-primary);
  border-bottom: 1px solid var(--border-muted, var(--border-default));
  vertical-align: top;
}

.iui-table tbody tr:last-child td {
  border-bottom: none;
}

.iui-table tbody tr:hover td {
  background: var(--surface-hover, var(--bg-hover));
}

.iui-table-card.is-compact th,
.iui-table-card.is-compact td {
  padding: 6px 10px;
  font-size: 12px;
}

.iui-table .align-left {
  text-align: left;
}

.iui-table .align-center {
  text-align: center;
}

.iui-table .align-right {
  text-align: right;
  font-family: var(--font-mono);
}

.iui-table .is-highlight {
  font-weight: 600;
  color: var(--text-primary);
  background: color-mix(in srgb, var(--accent-soft, rgba(127, 127, 127, 0.08)) 65%, transparent);
}
</style>
