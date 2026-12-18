import { createApp } from 'vue'
import App from './Root.vue'
import { initializeProfiles } from './profiles.js'
import './styles.css'

initializeProfiles().then(() => createApp(App).mount('#app')).catch(error => {
  const root = document.querySelector('#app')
  const message = document.createElement('p')
  message.style.padding = '24px'
  message.textContent = 'Не удалось открыть профиль. Данные сохранены. ' + error.message
  const retry = document.createElement('button')
  retry.textContent = 'Повторить'
  retry.onclick = () => location.reload()
  root.replaceChildren(message, retry)
})
