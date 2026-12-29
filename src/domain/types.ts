/**
 * Sin estado = todavía sin registrar. `skipped` es "no la comí": queda registrada
 * y cuenta para el cumplimiento sin sumar puntos, como "comí otra cosa".
 */
export type Status = 'done' | 'partial' | 'failed' | 'skipped'

export interface Section {
  title: string
  /** Cómo se usa la lista: "Elegí 1", "Libres", etc. Puede quedar vacío. */
  rule: string
  /** Cantidad de la sección tal como figura en el plan (ej. "300 g en crudo"). */
  quantity?: string
  /** Resumen corto de qué incluye, para verlo sin desplegar. */
  hint?: string
  options: string[]
}

export interface Meal {
  /** Slug del nombre. Estable entre planes para conservar marcas del día. */
  id: string
  name: string
  kind: 'meal' | 'snack'
  sections: Section[]
  /** `null` cuando la comida no lleva postre. */
  dessert: Section[] | null
}

export interface Plan {
  id: string
  name: string
  createdAt: string
  meals: Meal[]
  /** 0 cuando el plan no define agua. */
  waterLiters: number
  notes: Section[]
}

/** Cómo fue una parte de la comida: igual al plan, parecida (otro alimento del mismo grupo) o no la comí. */
export type PartState = 'same' | 'similar' | 'none'

/** Lo elegido para compensar una parte que faltó. */
export interface Makeup {
  id: string
  text: string
  /** Comida o colación en la que se compensa. */
  mealId: string
  /** Si alcanza para toda la porción o solo una parte. */
  covers: 'all' | 'part'
  /** Ya lo comí. */
  done?: boolean
}

export interface PartLog {
  state: PartState
  /** Qué comí en su lugar, cuando fue parecido. */
  text?: string
  makeup?: Makeup
}

export interface ItemLog {
  status?: Status
  /** Desglose por parte (clave: sección del plan). De acá sale `status` cuando está. */
  parts?: Record<string, PartLog>
  note?: string
  /** Chips opcionales: hambre, dónde, cómo me sentí. */
  context?: Record<string, string>
  /** Colación hecha junto con las demás. */
  combined?: boolean
}

export interface Extra {
  id: string
  text: string
  /** HH:MM, solo si se cargó en el momento. */
  time?: string
}

/**
 * Comida que no estaba en el plan y se agregó a un día puntual. Cuenta en el
 * registro y en el cumplimiento como cualquier otra; su estado, nota y contexto
 * van en `items[addedKey(id)]`.
 */
export interface AddedMeal {
  id: string
  name: string
  /** HH:MM, opcional. */
  time?: string
}

export interface DayLog {
  date: string
  planId: string
  items: Record<string, ItemLog>
  waterMl: number
  extras: Extra[]
  /** Comidas fuera del plan agregadas ese día. */
  added?: AddedMeal[]
  /** Última modificación (ms), para fusionar entre dispositivos. */
  updatedAt?: number
  /** Entrené ese día. */
  trained?: boolean
  /** Ids de los suplementos que tomé ese día. */
  supplements?: string[]
  /**
   * Hora de cambio (ms) de cada parte del día: `planId`, `waterMl`, `trained`,
   * `extras`, `supplements`, `added` e `item:<comida>`. Al fusionar, cada parte se decide
   * por separado (ver `domain/dayFields.ts`).
   */
  changedAt?: Record<string, number>
}

export interface Activation {
  /** Primer día (YYYY-MM-DD) en que rige el plan. */
  date: string
  planId: string
}

/**
 * Suplemento que se toma todos los días. Se carga una vez desde el día y
 * queda para los siguientes; no depende del plan.
 */
export interface Supplement {
  id: string
  name: string
  /** Primer día (YYYY-MM-DD) en que aparece. */
  since: string
  /**
   * Día desde el que deja de aparecer. Los días anteriores lo conservan.
   * `until <= since` es un suplemento borrado: queda para que la fusión no lo
   * resucite desde otro dispositivo.
   */
  until?: string
  /** Última modificación (ms), para fusionar cada suplemento por separado. */
  updatedAt?: number
}

export interface Settings {
  /** Hora habitual por comida (id → "HH:MM"). Sin valor se usa la sugerida. */
  mealTimes: Record<string, string>
  /** Fecha en que se completó la bienvenida. */
  onboardedAt?: string
  /** Lista completa, también los que se dejaron de tomar (con `until`). */
  supplements?: Supplement[]
  /** Entrenamientos por semana que me propongo. 0 = sin objetivo (se guarda para que la fusión no lo traiga de vuelta). */
  trainingGoal?: number
}

export interface AppData {
  settings?: Settings
  version: 1
  plans: Plan[]
  /** Ordenadas por fecha ascendente. */
  activations: Activation[]
  days: Record<string, DayLog>
  /**
   * Ids de planes borrados. Se conservan para que la fusión con otro
   * dispositivo (o con la base) no los resucite.
   */
  deletedPlans?: string[]
  /**
   * Último día (YYYY-MM-DD) cuyo aviso de "comidas sin registrar" se cerró.
   * Un día posterior sin registrar vuelve a mostrar el aviso.
   */
  dismissedMissedDay?: string
  /** Última modificación (ms). */
  updatedAt?: number
}
