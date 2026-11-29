import { useEffect, useRef, useState } from 'react'
import type { Account } from '../auth/AuthGate'
import { Avatar } from '../components/Avatar'
import { useCloseOnBack, useSheetDismiss } from '../components/common'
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

/** Ajustes de la cuenta: quién entró, objetivos, resumen para la nutricionista, backup, recordatorios y cerrar sesión. Se abre desde el avatar. */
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
          <Avatar user={user} size={56} />
          <div>
            {user ? (
              <>
                <h3>{user.name || user.email}</h3>
                {user.name && <p className="hint">{user.email}</p>}
                {account.offline && <p className="hint">Sin conexión</p>}
              </>
            ) : (
              <>
                <h3>Sin cuenta</h3>
                <p className="hint">Modo desarrollo: los datos quedan en este dispositivo.</p>
              </>
            )}
          </div>
        </section>

        <TrainingGoal goal={trainingGoal(data)} onChange={(goal) => update((current) => setTrainingGoal(current, goal))} />

        <h3 className="sheet-label">Para tu nutricionista</h3>
        <ul className="settings-list">
          <li>
            <button type="button" className="settings-row" onClick={onShare}>
              <Icon name="share" />
              <span>
                Compartir resumen
                <small>Una imagen o un texto con la semana, el mes o el período que elijas</small>
              </span>
            </button>
          </li>
        </ul>

        <h3 className="sheet-label">Tus datos</h3>
        <p className="hint">
          {user
            ? 'Se guardan en tu cuenta y en este dispositivo. Igual podés bajarte un backup cada tanto.'
            : 'Los datos viven solo en este dispositivo. Exportá cada tanto.'}
        </p>
        <ul className="settings-list">
          <li>
            <button type="button" className="settings-row" onClick={exportBackup}>
              <Icon name="download" />
              <span>
                Exportar datos
                <small>Baja un archivo .json con todo</small>
              </span>
            </button>
          </li>
          <li>
            <label className="settings-row">
              <Icon name="upload" />
              <span>
                Importar backup
                <small>Reemplaza los datos actuales</small>
              </span>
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
          </li>
        </ul>
        {backupMessage && (
          <p className="notice" role="status">
            {backupMessage}
          </p>
        )}

        {user && <RemindersSettings />}

        {user && (
          <>
            <button type="button" className="button secondary block settings-signout" onClick={signOut}>
              <Icon name="logout" size={18} />
              Cerrar sesión
            </button>
            {accountError && (
              <p className="notice error" role="alert">
                {accountError}
              </p>
            )}
          </>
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
    <>
      <h3 className="sheet-label">Objetivos</h3>
      <div className="goal-row">
        <span>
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
      <p className="hint">Lo ves al marcar el entrenamiento del día y en el resumen para la nutricionista.</p>
    </>
  )
}
