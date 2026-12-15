import { useEffect, useRef, useState } from 'react'
import type { Account } from '../auth/AuthGate'
import { Avatar } from '../components/Avatar'
import { ClaudeSettings } from '../components/ClaudeSettings'
import { SettingsIcon, SettingsSection, useCloseOnBack, useSheetDismiss } from '../components/common'
import { RemindersSettings } from '../components/RemindersSettings'
import { Icon } from '../components/icons'
import { trainingGoal } from '../domain/summary'
import { setTrainingGoal } from '../domain/tracking'
import type { AppData } from '../domain/types'
import { MAX_TRAINING_GOAL, parseData } from '../store/storage'
import type { Update } from '../store/useAppData'
import { APP_BUILT_AT, APP_VERSION } from '../update'

interface Props {
  account: Account
  data: AppData
  update: Update
  /** Reemplaza todos los datos, también en la base. */
  replace: (data: AppData) => void
  today: string
  /** Abre la hoja para compartir el resumen con la nutricionista. */
  onShare: () => void
  onClose: () => void
}

/** Ajustes de la cuenta: quién entró, objetivos, resumen para la nutricionista, backup, recordatorios, conector de Claude y cerrar sesión. Se abre desde el avatar. */
export function SettingsSheet({ account, data, update, replace, today, onShare, onClose }: Props) {
  const [backupMessage, setBackupMessage] = useState('')
  const [accountError, setAccountError] = useState('')
  const panel = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const { user } = account
  useCloseOnBack(onClose)
  useSheetDismiss(panel, onClose)

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    panel.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = previousOverflow
      previousFocus?.focus()
    }
  }, [])

  const signOut = async () => setAccountError((await account.signOut()) ?? '')

  const exportBackup = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `meal-plan-backup-${today}.json`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const restoreBackup = async (backup: File) => {
    const restored = parseData(await backup.text())
    if (!restored) {
      setBackupMessage('Ese archivo no es un backup válido.')
      return
    }
    const count = Object.keys(restored.days).length
    if (!window.confirm(`Se van a reemplazar todos los datos actuales por el backup (${count} días). ¿Seguir?`)) return
    replace(restored)
    setBackupMessage('Backup restaurado.')
  }

  return (
    <div className="sheet-backdrop settings-backdrop" onClick={onClose}>
      <div
        ref={panel}
        className="sheet settings-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="sheet-handle" aria-hidden="true" />
        <header className="sheet-header settings-header">
          <h2 id="settings-title">Ajustes</h2>
          <button type="button" className="icon-button" aria-label="Cerrar" onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>

        <section className="settings-profile" aria-label="Cuenta">
          <Avatar user={user} size={52} />
          <div>
            {user ? (
              <>
                <h3>{user.name || user.email}</h3>
                {user.name && <p>{user.email}</p>}
                {account.offline && <span className="settings-badge">Sin conexión</span>}
              </>
            ) : (
              <>
                <h3>Sin cuenta</h3>
                <p>Modo desarrollo: los datos quedan en este dispositivo.</p>
              </>
            )}
          </div>
        </section>

        <SettingsSection
          title="Objetivos"
          footer="Lo ves al marcar el entrenamiento del día y en el resumen para la nutricionista."
        >
          <TrainingGoal goal={trainingGoal(data)} onChange={(goal) => update((current) => setTrainingGoal(current, goal))} />
        </SettingsSection>

        {user && <RemindersSettings />}

        {user && !account.offline && <ClaudeSettings />}

        <SettingsSection title="Para tu nutricionista">
          <button type="button" className="settings-row" onClick={onShare}>
            <SettingsIcon name="share" />
            <span className="settings-text">
              Compartir resumen
              <small>Imagen o texto de la semana, el mes o el período que elijas</small>
            </span>
            <Icon name="right" size={18} />
          </button>
        </SettingsSection>

        <SettingsSection
          title="Tus datos"
          footer={
            user
              ? 'Se guardan en tu cuenta y en este dispositivo. Igual podés bajarte un backup cada tanto.'
              : 'Los datos viven solo en este dispositivo. Exportá cada tanto.'
          }
        >
          <button type="button" className="settings-row" onClick={exportBackup}>
            <SettingsIcon name="download" />
            <span className="settings-text">
              Exportar datos
              <small>Un archivo .json con todo</small>
            </span>
            <Icon name="right" size={18} />
          </button>
          <label className="settings-row">
            <SettingsIcon name="upload" />
            <span className="settings-text">
              Importar backup
              <small>Reemplaza los datos actuales</small>
            </span>
            <Icon name="right" size={18} />
            <input
              className="sr-only"
              type="file"
              accept="application/json,.json"
              onChange={(event) => {
                const backup = event.target.files?.[0]
                event.target.value = ''
                if (backup) void restoreBackup(backup)
              }}
            />
          </label>
        </SettingsSection>
        {backupMessage && (
          <p className="notice" role="status">
            {backupMessage}
          </p>
        )}

        {user && (
          <div className="settings-section">
            <div className="settings-group">
              <button type="button" className="settings-row settings-signout" onClick={signOut}>
                <Icon name="logout" />
                <span className="settings-text">Cerrar sesión</span>
              </button>
            </div>
            {accountError && (
              <p className="notice error" role="alert">
                {accountError}
              </p>
            )}
          </div>
        )}

        <p className="hint settings-version">
          Versión {APP_VERSION.split('-')[0]} · {new Date(APP_BUILT_AT).toLocaleDateString('es-AR')}
        </p>
      </div>
    </div>
  )
}

function TrainingGoal({ goal, onChange }: { goal: number; onChange: (goal: number) => void }) {
  return (
    <div className="settings-row">
      <SettingsIcon name="entreno" tone="entreno" />
      <span className="settings-text">
        Entrenamiento
        <small>{goal ? `${goal} ${goal === 1 ? 'vez' : 'veces'} por semana` : 'Sin objetivo'}</small>
      </span>
      <div className="stepper" role="group" aria-label="Entrenamientos por semana">
        <button type="button" aria-label="Uno menos" disabled={goal === 0} onClick={() => onChange(goal - 1)}>
          <Icon name="minus" size={18} />
        </button>
        <output aria-live="polite">{goal}</output>
        <button type="button" aria-label="Uno más" disabled={goal === MAX_TRAINING_GOAL} onClick={() => onChange(goal + 1)}>
          <Icon name="plus" size={18} />
        </button>
      </div>
    </div>
  )
}
