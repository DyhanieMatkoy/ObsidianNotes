<template><App :key="revision" @context-change="revision++" /></template>
<script setup>
import { ref } from 'vue'
import App from './App.vue'
const revision = ref(0)
</script>
