<script setup lang="ts">
const topBar = ref<HTMLElement>()
const content = ref<HTMLElement>()
const contentWidth = ref(0)
const viewportWidth = ref(0)
const needsScroll = computed(() => contentWidth.value > viewportWidth.value + 1)

let syncing = false
function sync(source: HTMLElement, target: HTMLElement) {
  if (syncing) {
    return
  }
  syncing = true
  target.scrollLeft = source.scrollLeft
  requestAnimationFrame(() => {
    syncing = false
  })
}

function onTopScroll() {
  if (topBar.value && content.value) {
    sync(topBar.value, content.value)
  }
}
function onContentScroll() {
  if (content.value && topBar.value) {
    sync(content.value, topBar.value)
  }
}

let observer: ResizeObserver | undefined
onMounted(() => {
  const el = content.value
  if (!el) {
    return
  }
  const update = () => {
    contentWidth.value = el.scrollWidth
    viewportWidth.value = el.clientWidth
  }
  update()
  observer = new ResizeObserver(update)
  observer.observe(el)
  if (el.firstElementChild) observer.observe(el.firstElementChild)
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div>
    <div
      v-show="needsScroll"
      ref="topBar"
      class="mb-1 h-4 overflow-x-auto overflow-y-hidden"
      aria-hidden="true"
      @scroll="onTopScroll"
    >
      <div :style="{ width: `${contentWidth}px`, height: '1px' }" />
    </div>
    <div
      ref="content"
      class="overflow-x-auto"
      @scroll="onContentScroll"
    >
      <slot />
    </div>
  </div>
</template>
