import { useEffect, useState } from 'react'
import { SettingsIcon, SettingsSection } from './common'
import { Icon } from './icons'

interface Connection {
  id: string
  name: string
  createdAt: number
  lastUsedAt: number | null
}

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

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setMessage('Dirección copiada.')
    } catch {
      setMessage(url)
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
      footer="En Claude: Ajustes → Conectores → Agregar conector personalizado, con esta dirección. Entrás con tu cuenta de Google y Claude puede ver y cargar tu registro."
    >
      <button type="button" className="settings-row" onClick={copy}>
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
