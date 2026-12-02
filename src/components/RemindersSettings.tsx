import { useEffect, useState } from 'react'
import { DEFAULT_DAY_END, type ReminderMode } from '../domain/reminders'
import { SettingsIcon, SettingsSection } from './common'
import { Icon } from './icons'
import { currentPrefs, disableReminders, enableReminders, pushSupport, readPrefs, resyncReminders, sendTestReminder } from '../store/push'

type Choice = ReminderMode | 'off'

const CHOICES: { value: Choice; label: string; hint: string }[] = [
  { value: 'off', label: 'Apagados', hint: 'No llega ningún aviso.' },
  { value: 'minimo', label: 'Mínimo', hint: 'Un aviso a la noche, solo si quedó algo sin marcar.' },
  {
    value: 'normal',
    label: 'Normal',
    hint: 'Además, una hora después de cada comida si no la marcaste (como mucho 2 por día). Se marca desde la notificación.',
  },
]

/** La tarea del servidor corre en punto y a las y media. */
const DAY_END_OPTIONS = ['20:00', '20:30', '21:00', '21:30', '22:00', '22:30', '23:00', '23:30']

const SUPPORT_MESSAGES = {
  unsupported: 'Este navegador no puede recibir notificaciones.',
  install: 'En iPhone, primero agregá la app a la pantalla de inicio (Compartir → Agregar a inicio).',
  denied: 'Las notificaciones están bloqueadas. Se habilitan desde los ajustes del navegador para este sitio.',
}

/** Recordatorios de este dispositivo, dentro de Ajustes. */
export function RemindersSettings() {
  const [support] = useState(pushSupport)
  const [choice, setChoice] = useState<Choice>('off')
  const [dayEnd, setDayEnd] = useState(DEFAULT_DAY_END)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [testNote, setTestNote] = useState('')

  useEffect(() => {
    let active = true
    // Aunque estén apagados o se haya perdido la suscripción, el horario elegido se mantiene.
    const saved = readPrefs()
    if (saved) setDayEnd(saved.dayEnd)
    void resyncReminders()
      .then(currentPrefs)
      .then((prefs) => {
        if (!active || !prefs) return
        setChoice(prefs.mode)
        setDayEnd(prefs.dayEnd)
      })
    return () => {
      active = false
    }
  }, [])

  const save = async (nextChoice: Choice, nextDayEnd: string) => {
    setBusy(true)
    setMessage('')
    setTestNote('')
    const error =
      nextChoice === 'off' ? await disableReminders() : await enableReminders({ mode: nextChoice, dayEnd: nextDayEnd })
    setBusy(false)
    if (error) {
      setMessage(error)
      return
    }
    setChoice(nextChoice)
    setDayEnd(nextDayEnd)
  }

  const test = async () => {
    setBusy(true)
    setMessage('')
    setTestNote('')
    const error = await sendTestReminder()
    setBusy(false)
    if (error) setMessage(error)
    else setTestNote('Enviado. Tendría que llegar en unos segundos; si no llega, revisá los permisos de notificaciones del teléfono.')
  }

  const selected = CHOICES.find((entry) => entry.value === choice)!
  return (
    <SettingsSection
      title="Recordatorios"
      footer="Solo avisan lo que quedó sin marcar en este dispositivo. Si ya lo registraste, no llega nada."
    >
      {support !== 'ok' ? (
        <div className="settings-row">
          <SettingsIcon name="bell" />
          <span className="settings-text">
            Notificaciones
            <small>{SUPPORT_MESSAGES[support]}</small>
          </span>
        </div>
      ) : (
        <>
          <div className="settings-block">
            <div className="segmented" role="group" aria-label="Recordatorios">
              {CHOICES.map((entry) => (
                <button
                  key={entry.value}
                  type="button"
                  aria-pressed={choice === entry.value}
                  disabled={busy}
                  onClick={() => choice !== entry.value && void save(entry.value, dayEnd)}
                >
                  {entry.label}
                </button>
              ))}
            </div>
            <p className="settings-hint">{selected.hint}</p>
          </div>
          {choice !== 'off' && (
            <label className="settings-row">
              <SettingsIcon name="cena" />
              <span className="settings-text">
                Cierre del día
                <small>El aviso de la noche llega a esta hora</small>
              </span>
              <select value={dayEnd} disabled={busy} onChange={(event) => void save(choice, event.target.value)}>
                {DAY_END_OPTIONS.map((time) => (
                  <option key={time} value={time}>
                    {time}
                  </option>
                ))}
              </select>
            </label>
          )}
          {choice !== 'off' && (
            <button type="button" className="settings-row" disabled={busy} onClick={() => void test()}>
              <SettingsIcon name="bell" />
              <span className="settings-text">Mandar una de prueba</span>
              <Icon name="right" size={18} />
            </button>
          )}
          {testNote && (
            <p className="settings-hint settings-note" role="status">
              {testNote}
            </p>
          )}
          {message && (
            <p className="notice error settings-note" role="alert">
              {message}
            </p>
          )}
        </>
      )}
    </SettingsSection>
  )
}
