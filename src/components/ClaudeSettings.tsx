import { useEffect, useState } from 'react'
import { SettingsIcon, SettingsSection } from './common'
import { Icon } from './icons'

interface Connection {
  id: string
  name: string
  createdAt: number
  lastUsedAt: number | null
}

/** Nombre con el que aparece el conector en Claude. */
export const CONNECTOR_NAME = 'meal-tracker'

/**
 * Link de instalación de claude.ai (el mismo que usa Gastienzos): abre "Agregar conector personalizado"
 * con nombre y dirección ya cargados. Solo completa el formulario: la persona revisa y toca Agregar.
 */
export const claudeInstallLink = (url: string) =>
  `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=${encodeURIComponent(CONNECTOR_NAME)}&connectorUrl=${encodeURIComponent(url)}`

/** Comando para Claude Code; con --scope user queda en todos los proyectos. */
export const claudeCodeCommand = (url: string) => `claude mcp add --transport http --scope user ${CONNECTOR_NAME} ${url}`

const day = (ms: number) => new Date(ms).toLocaleDateString('es-AR', { day: 'numeric', month: 'short' })

/** Conector MCP: la dirección para agregarlo en Claude y las conexiones activas, con su botón para cortarlas. */
export function ClaudeSettings() {
  const url = `${window.location.origin}/api/mcp`
  const [connections, setConnections] = useState<Connection[] | null>(null)
  const [message, setMessage] = useState('')

  const load = async () => {
    try {
      const response = await fetch('/api/mcp/connections', { credentials: 'same-origin' })
      if (!response.ok) throw new Error()
      setConnections(((await response.json()) as { connections: Connection[] }).connections)
    } catch {
      setMessage('No se pudieron leer las conexiones. Revisá tu conexión.')
    }
  }

  useEffect(() => {
    void load()
  }, [])

  const copy = async (text: string, done: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setMessage(done)
    } catch {
      setMessage(text)
    }
  }

  const disconnect = async (connection: Connection) => {
    if (!window.confirm(`¿Desconectar ${connection.name || 'esta conexión'}? Vas a tener que volver a conectarla.`)) return
    setMessage('')
    try {
      const response = await fetch(`/api/mcp/connections?id=${encodeURIComponent(connection.id)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      })
      if (!response.ok) throw new Error()
      setConnections((current) => current?.filter((entry) => entry.id !== connection.id) ?? null)
    } catch {
      setMessage('No se pudo desconectar. Probá de nuevo.')
    }
  }

  return (
    <SettingsSection
      title="Claude"
      footer="Al conectar, Claude abre esta app para que entres con tu cuenta de Google; no hace falta ninguna clave. A mano es lo mismo: en Claude, Ajustes → Conectores → Agregar conector personalizado, con la dirección. En el plan gratis entra un solo conector personalizado."
    >
      <a className="settings-row" href={claudeInstallLink(url)} target="_blank" rel="noopener noreferrer">
        <SettingsIcon name="plus" />
        <span className="settings-text">
          Agregar a Claude
          <small>Abre claude.ai con el conector cargado: tocá Agregar y después Conectar.</small>
        </span>
      </a>
      <button
        type="button"
        className="settings-row"
        onClick={() => void copy(claudeCodeCommand(url), 'Comando copiado. Pegalo en la terminal y después, en Claude Code, /mcp → meal-tracker → Authenticate.')}
      >
        <SettingsIcon name="note" />
        <span className="settings-text">
          Copiar comando para Claude Code
          <small>Lo agrega en la terminal; después /mcp → Authenticate.</small>
        </span>
      </button>
      <button type="button" className="settings-row" onClick={() => void copy(url, 'Dirección copiada.')}>
        <SettingsIcon name="share" />
        <span className="settings-text">
          Copiar dirección del conector
          <small>{url}</small>
        </span>
      </button>
      {connections?.map((connection) => (
        <div key={connection.id} className="settings-row">
          <SettingsIcon name="person" />
          <span className="settings-text">
            {connection.name || 'Cliente MCP'}
            <small>
              Conectado el {day(connection.createdAt)}
              {connection.lastUsedAt ? ` · usado el ${day(connection.lastUsedAt)}` : ''}
            </small>
          </span>
          <button type="button" className="icon-button" aria-label="Desconectar" onClick={() => void disconnect(connection)}>
            <Icon name="close" size={18} />
          </button>
        </div>
      ))}
      {message && (
        <p className="settings-row hint" role="status">
          {message}
        </p>
      )}
    </SettingsSection>
  )
}
