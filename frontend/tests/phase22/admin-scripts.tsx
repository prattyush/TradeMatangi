import React from 'react'
import { createRoot } from 'react-dom/client'
import SettingsModal from '../../src/components/SettingsModal'
const admin = new URLSearchParams(location.search).get('admin') === '1'
localStorage.setItem('auth_user', JSON.stringify({ userId: admin ? 'admin' : 'user', isAdmin: admin }))
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <SettingsModal date="2026-10-09" isAdmin={admin} sessionActive={false} onWalletReset={() => {}} onSizingModeChange={() => {}}
      onTargetDeviationChange={() => {}} onBrokerageChange={() => {}} onStrategySettingsChange={() => {}} />
  </React.StrictMode>
)
