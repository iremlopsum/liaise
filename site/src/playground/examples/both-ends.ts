import { createApi, defineRequest, type StandardSchemaV1 } from 'liaise'
import { implement, mount } from 'liaise/server'
import { fetchFrom } from 'liaise/testing'

type Note = { id: string; body: string }

// The definition both ends import: one method, one path, two declared failures.
const saveNote = defineRequest<Note, Note>()({
  method: 'PUT',
  path: '/notes/:id',
  errors: { invalid: 400, conflict: 409 },
})

// Zod, Valibot and ArkType all work here. This one is written by hand, so the example needs no package.
const noteInput: StandardSchemaV1<Note> = {
  '~standard': {
    version: 1,
    vendor: 'playground',
    validate: (value) => {
      const note = value as Partial<Note>
      return typeof note.id === 'string' && typeof note.body === 'string' && note.body !== ''
        ? { value: { id: note.id, body: note.body } }
        : { issues: [{ message: 'body must be a non-empty string', path: ['body'] }] }
    },
  },
}

// The server: it never sees a request the schema refused.
const notes = new Map<string, string>()
const handler = mount(
  [
    implement(saveNote, { input: noteInput }, ({ id, body }) => {
      const existing = notes.get(id)
      if (existing !== undefined) return { error: { code: 'conflict' as const, payload: { id, body: existing } } }
      notes.set(id, body)
      return { data: { id, body } }
    }),
  ],
  { onError: (error) => console.error(error) },
)

// The client: fetchFrom hands each call straight to the handler, so no request leaves the page.
const api = createApi({ baseUrl: 'https://api.example.com', requests: { saveNote }, fetch: fetchFrom(handler) })

async function save(id: string, body: string) {
  const { data, error } = await api.saveNote({ id, body })
  if (!error) console.log(`saved ${data.id}: ${data.body}`)
  else if (error.code === 'conflict') console.log(`conflict: ${id} already says "${(error.payload as Note).body}"`)
  else if (error.code === 'invalid') console.log(`invalid: ${(error.payload as { issues: { message: string }[] }).issues[0].message}`)
  else console.log(error.kind, error.status)
}

await save('n1', 'hello')
await save('n1', 'again')
await save('n2', '')
