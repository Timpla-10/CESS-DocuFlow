import type { Database, FacultyEntry, Subject, User } from './types'

// Older teaching assignments predate account IDs. Match those only when the
// instructor's name and department identify one faculty account.
export function facultyAccount(entry: FacultyEntry, users: User[]) {
  const accountId = entry.userId ?? entry.id
  const linked = users.find((person) => person.id === accountId)
  if (linked || entry.userId) return linked
  const normalize = (value: string) => value.trim().toLowerCase()
  const matches = users.filter((person) => person.role === 'faculty' &&
    normalize(person.name) === normalize(entry.name) &&
    normalize(person.department) === normalize(entry.department))
  return matches.length === 1 ? matches[0] : undefined
}

export function facultyDirectoryEntries(db: Database): FacultyEntry[] {
  const entries = new Map<string, FacultyEntry>()
  for (const person of db.users) {
    if (person.active && person.role === 'faculty') {
      entries.set(person.id, { id: person.id, userId: person.id, name: person.name, department: person.department, subjects: [] })
    }
  }
  for (const entry of db.faculty) {
    const account = facultyAccount(entry, db.users)
    if (!account || !account.active || account.role !== 'faculty') continue
    const key = account.id
    const member = entries.get(key) ?? { ...entry, id: account.id, userId: account.id, subjects: [] }
    for (const subject of entry.subjects) {
      if (!member.subjects.some((item) => item.code === subject.code)) member.subjects.push({ ...subject })
    }
    entries.set(key, member)
  }
  const syllabi = (db.syllabi ?? []).filter((record) => record.status === 'active')
    .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt))
  for (const record of syllabi) {
    const assigned = db.faculty.find((entry) => entry.id === record.facultyId)
    const key = assigned ? facultyAccount(assigned, db.users)?.id ?? assigned.userId ?? assigned.id : record.facultyUserId ?? record.facultyId
    const member = entries.get(key)
    if (!member) continue
    const subject = member.subjects.find((item) => item.code === record.subjectCode)
    if (subject) subject.syllabusFile ??= record.fileName
    else member.subjects.push({ code: record.subjectCode, title: record.subjectTitle, syllabusFile: record.fileName })
  }
  return Array.from(entries.values()).sort((a, b) => a.name.localeCompare(b.name))
}

export function teachingAssignment(db: Database, member: FacultyEntry, subject: Subject) {
  return db.faculty.find((entry) =>
    (entry.id === member.id || (member.userId && facultyAccount(entry, db.users)?.id === member.userId)) &&
    entry.subjects.some((item) => item.code === subject.code))
}

export function directorySyllabus(db: Database, member: FacultyEntry, subject: Subject) {
  const assignment = teachingAssignment(db, member, subject)
  return db.syllabi?.filter((record) =>
    (record.facultyId === (assignment?.id ?? member.id) || (member.userId && record.facultyUserId === member.userId)) &&
    record.subjectCode === subject.code && record.fileName === subject.syllabusFile)
    .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt))[0]
}
