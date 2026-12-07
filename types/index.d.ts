// What app-look reads from another mod, if it is installed. app-look itself
// adds nothing to `$` and keeps no named values.
//
// The dispatch mod (a manager session that hands tasks to executor agents)
// keeps, in its manager session only, how each task is marked: app-look then
// draws a coloured edge on the rows that belong to a task. Without dispatch,
// or in any other session, the value is never written and nothing changes.
// This copies dispatch's own declaration of that value.

/** How one task is marked: its edge colour (fixed) and its status light now. */
export type TaskMark = {
  id: string
  colour: string
  light: string
  status: string
}

export type TaskMarks = {
  /** Each task's mark, by its id in lower case. */
  tasks: Record<string, TaskMark>
  /** Each executor's agent id to its task's id in lower case. */
  agents: Record<string, string>
}

declare module 'claude-code' {
  interface PluginState {
    dispatch: {
      marks: TaskMarks
    }
  }
}
