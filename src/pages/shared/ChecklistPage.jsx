// src/pages/shared/ChecklistPage.jsx
// Class checklist matrix: students x activities with M/A/R/P cells.
// Teacher sees their own class, admin sees every class (with a class filter).
import { useState, useEffect, useMemo, Fragment } from 'react'
import * as XLSX from 'xlsx'
import { supabase } from '../../supabase/client'
import { useAuth } from '../../contexts/AuthContext'
import {
  getAllStudents,
  getStudentsByClass,
  getCurriculumForGrade,
  getObservationsByStudent,
} from '../../supabase/services'
import { PageHeader, Spinner, GradeBadge, EmptyState } from '../../components/UI'
import { LEVEL_COLORS, LEVEL_FULL, GRADES, TEAL } from '../../utils/theme'

// ─── Constants and small helpers ──────────────────────────────────────────────
const WEIGHT = { M: 1, A: 2, R: 3, P: 4 }
const LEVEL_ORDER = ['P', 'R', 'A', 'M']
const TERMS = [
  { id: 'Latest', label: 'Latest' },
  { id: 'T1',     label: 'Term 1' },
  { id: 'T2',     label: 'Term 2' },
  { id: 'T3',     label: 'Term 3' },
]

const natural = (a, b) =>
  String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true })
const stageOf = (avg) => ['', 'M', 'A', 'R', 'P'][Math.min(4, Math.max(1, Math.round(avg)))]
const fmtDate = (d) => {
  const x = new Date(d)
  return isNaN(x) ? String(d) : x.toLocaleDateString('en-IN')
}
const lastDateOf = (dates) =>
  dates && dates.length ? [...dates].sort()[dates.length - 1] : null
const classOf = (s) => s.class_id || s.classId || ''

// cellMap[studentId][activityId][term] = { level, count, dates, term }
function lookupCell(cellMap, term, sid, aid) {
  const byTerm = cellMap[sid]?.[aid]
  if (!byTerm) return null
  if (term !== 'Latest') return byTerm[term] || null
  return byTerm.T3 || byTerm.T2 || byTerm.T1 || null
}

function flattenTree(tree) {
  const out = []
  for (const sub of tree) {
    for (const cat of sub.categories || []) {
      for (const sk of cat.skills || []) {
        for (const a of sk.activities || []) {
          out.push({
            id: a.id, name: a.name,
            skill: sk.name, skillId: sk.id,
            category: cat.name, categoryId: cat.id,
            subject: sub.name, subjectId: sub.id,
          })
        }
      }
    }
  }
  return out
}

// Supabase returns at most 1000 rows per request, so page through the results
async function fetchProgress({ grade, classId }) {
  const rows = []
  const size = 1000
  for (let from = 0; ; from += size) {
    let q = supabase
      .from('progress')
      .select('*')
      .eq('grade', grade)
      .order('id')
      .range(from, from + size - 1)
    if (classId) q = q.eq('class_id', classId)
    const { data, error } = await q
    if (error) throw error
    rows.push(...data)
    if (data.length < size) break
  }
  return rows
}

// ─── Small presentational pieces ──────────────────────────────────────────────
function LevelBox({ level, size = 22 }) {
  return (
    <div style={{
      width: size + 4, height: size, borderRadius: 5, flexShrink: 0,
      background: LEVEL_COLORS[level] || '#A0AEC0', color: 'white',
      fontSize: 11, fontWeight: 800,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    }}>{level}</div>
  )
}

function CellBox({ rec }) {
  if (!rec) return <div style={{ width: 26, height: 22 }} />
  const last = lastDateOf(rec.dates)
  const tip = `${LEVEL_FULL[rec.level] || rec.level} · ${rec.term} · practised ${rec.count}x${last ? ' · last ' + fmtDate(last) : ''}`
  return (
    <div title={tip} style={{
      width: 26, height: 22, borderRadius: 5, margin: '0 auto',
      background: LEVEL_COLORS[rec.level] || '#A0AEC0', color: 'white',
      fontSize: 11, fontWeight: 800,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    }}>{rec.level}</div>
  )
}

function DistributionBar({ totals }) {
  const sum = LEVEL_ORDER.reduce((s, l) => s + (totals[l] || 0), 0)
  if (!sum) return <div style={{ fontSize: 12, color: '#A0AEC0' }}>Nothing logged yet.</div>
  return (
    <div>
      <div style={{ display: 'flex', height: 18, borderRadius: 6, overflow: 'hidden', gap: 1 }}>
        {['M', 'A', 'R', 'P'].map(l => totals[l] > 0 && (
          <div key={l} style={{ flex: totals[l], background: LEVEL_COLORS[l] }} title={`${l}: ${totals[l]}`} />
        ))}
      </div>
      <div style={{ display: 'flex', gap: 12, marginTop: 8, flexWrap: 'wrap' }}>
        {['M', 'A', 'R', 'P'].map(l => (
          <span key={l} style={{ fontSize: 12, color: '#4A5568', display: 'flex', alignItems: 'center', gap: 5 }}>
            <LevelBox level={l} size={16} /> {totals[l] || 0}
          </span>
        ))}
      </div>
    </div>
  )
}

// ─── Page ─────────────────────────────────────────────────────────────────────
export default function ChecklistPage({ role }) {
  const { profile } = useAuth()
  const myClass = profile?.classId || profile?.class_id

  const [students,    setStudents]    = useState([])
  const [grade,       setGrade]       = useState(null)
  const [classFilter, setClassFilter] = useState('All')
  const [subjectFilter, setSubjectFilter] = useState('All')
  const [term,        setTerm]        = useState('Latest')
  const [orientation, setOrientation] = useState('cols') // cols = students across the top
  const [search,      setSearch]      = useState('')
  const [sortBy,      setSortBy]      = useState('name')
  const [hideEmpty,   setHideEmpty]   = useState(false)
  const [collapsed,   setCollapsed]   = useState(new Set())

  const [curriculum,  setCurriculum]  = useState([])
  const [progress,    setProgress]    = useState([])
  const [loadingBase, setLoadingBase] = useState(true)
  const [loadingCurr, setLoadingCurr] = useState(false)
  const [loadingProg, setLoadingProg] = useState(false)
  const [error,       setError]       = useState('')

  const [detail,       setDetail]       = useState(null) // {type, ...}
  const [notes,        setNotes]        = useState([])
  const [notesLoading, setNotesLoading] = useState(false)

  // 1. Students (once)
  useEffect(() => {
    let cancel = false
    ;(async () => {
      try {
        const list = role === 'teacher'
          ? await getStudentsByClass(myClass)
          : await getAllStudents()
        if (cancel) return
        setStudents(list)
        setGrade(GRADES.find(g => list.some(s => s.grade === g)) || GRADES[0])
      } catch (e) {
        if (!cancel) setError('Failed to load students: ' + e.message)
      } finally {
        if (!cancel) setLoadingBase(false)
      }
    })()
    return () => { cancel = true }
  }, [role, myClass])

  // 2. Curriculum for the selected grade
  useEffect(() => {
    if (!grade) return
    let cancel = false
    setLoadingCurr(true)
    setSubjectFilter('All')
    setCollapsed(new Set())
    setDetail(null)
    getCurriculumForGrade(grade)
      .then(c => { if (!cancel) setCurriculum(c) })
      .catch(e => { if (!cancel) setError('Failed to load curriculum: ' + e.message) })
      .finally(() => { if (!cancel) setLoadingCurr(false) })
    return () => { cancel = true }
  }, [grade])

  // 3. Progress for the selected grade (and class)
  const scopeClass = role === 'teacher' ? myClass : (classFilter === 'All' ? null : classFilter)
  useEffect(() => {
    if (!grade) return
    let cancel = false
    setLoadingProg(true)
    fetchProgress({ grade, classId: scopeClass })
      .then(rows => { if (!cancel) setProgress(rows) })
      .catch(e => { if (!cancel) setError('Failed to load progress: ' + e.message) })
      .finally(() => { if (!cancel) setLoadingProg(false) })
    return () => { cancel = true }
  }, [grade, scopeClass])

  // Observations for the open student drawer
  useEffect(() => {
    if (detail?.type !== 'student') { setNotes([]); return }
    let cancel = false
    setNotesLoading(true)
    getObservationsByStudent(detail.id)
      .then(n => { if (!cancel) setNotes(n || []) })
      .catch(() => { if (!cancel) setNotes([]) })
      .finally(() => { if (!cancel) setNotesLoading(false) })
    return () => { cancel = true }
  }, [detail?.type, detail?.id])

  // ── Derived data ────────────────────────────────────────────────────────────
  const cellMap = useMemo(() => {
    const m = {}
    progress.forEach(r => {
      const sid = r.student_id, aid = r.activity_id
      if (!sid || !aid) return
      if (!m[sid]) m[sid] = {}
      if (!m[sid][aid]) m[sid][aid] = {}
      m[sid][aid][r.term] = {
        level: r.level,
        count: r.total_practice_count ?? 0,
        dates: Array.isArray(r.dates) ? r.dates : [],
        term: r.term,
      }
    })
    return m
  }, [progress])

  const getCell = (sid, aid) => lookupCell(cellMap, term, sid, aid)

  const classOptions = useMemo(
    () => [...new Set(students.filter(s => s.grade === grade).map(classOf).filter(Boolean))].sort(natural),
    [students, grade]
  )

  const gradeStudents = useMemo(() => students.filter(s => s.grade === grade), [students, grade])

  const allActsFull = useMemo(() => flattenTree(curriculum), [curriculum])

  const allActs = useMemo(
    () => flattenTree(subjectFilter === 'All' ? curriculum : curriculum.filter(s => s.id === subjectFilter)),
    [curriculum, subjectFilter]
  )

  const studentStats = useMemo(() => {
    const out = {}
    gradeStudents.forEach(s => {
      const c = { M: 0, A: 0, R: 0, P: 0, NA: 0 }
      let wsum = 0, n = 0
      allActs.forEach(a => {
        const rec = lookupCell(cellMap, term, s.id, a.id)
        if (!rec) return
        c[rec.level] = (c[rec.level] || 0) + 1
        if (WEIGHT[rec.level]) { wsum += WEIGHT[rec.level]; n++ }
      })
      out[s.id] = { ...c, scored: n, logged: n + c.NA, avg: n ? wsum / n : 0 }
    })
    return out
  }, [gradeStudents, allActs, cellMap, term])

  const visibleStudents = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = gradeStudents.filter(s =>
      (role === 'teacher' || classFilter === 'All' || classOf(s) === classFilter) &&
      (!q || s.name.toLowerCase().includes(q))
    )
    const avg = (s) => studentStats[s.id]?.avg || 0
    const attentionKey = (s) => (avg(s) === 0 ? 99 : avg(s))
    return list.sort((a, b) => {
      if (sortBy === 'class')     return natural(classOf(a), classOf(b)) || natural(a.name, b.name)
      if (sortBy === 'best')      return avg(b) - avg(a) || natural(a.name, b.name)
      if (sortBy === 'attention') return attentionKey(a) - attentionKey(b) || natural(a.name, b.name)
      return natural(a.name, b.name)
    })
  }, [gradeStudents, role, classFilter, search, sortBy, studentStats])

  const visibleTree = useMemo(() => {
    const out = []
    for (const sub of curriculum) {
      if (subjectFilter !== 'All' && sub.id !== subjectFilter) continue
      const cats = []
      for (const cat of sub.categories || []) {
        const skills = []
        for (const sk of cat.skills || []) {
          const acts = (sk.activities || []).filter(a =>
            !hideEmpty || visibleStudents.some(s => lookupCell(cellMap, term, s.id, a.id))
          )
          if (acts.length) skills.push({ ...sk, activities: acts })
        }
        if (skills.length) cats.push({ ...cat, skills })
      }
      if (cats.length) out.push({ ...sub, categories: cats })
    }
    return out
  }, [curriculum, subjectFilter, hideEmpty, visibleStudents, cellMap, term])

  const visibleActs = useMemo(() => flattenTree(visibleTree), [visibleTree])

  const toggleCollapse = (key) => setCollapsed(prev => {
    const next = new Set(prev)
    next.has(key) ? next.delete(key) : next.add(key)
    return next
  })

  const collapseAllCategories = () => {
    const keys = new Set()
    visibleTree.forEach(sub => sub.categories.forEach(c => keys.add('cat:' + c.id)))
    setCollapsed(keys)
  }

  // ── Excel export ────────────────────────────────────────────────────────────
  const exportExcel = () => {
    if (!visibleActs.length || !visibleStudents.length) {
      alert('Nothing to export for the current filters.')
      return
    }
    const names = visibleStudents.map(s => s.name)

    // Sheet 1: the matrix exactly as shown (activities down, students across)
    const matrix = [
      ['Subject', 'Category', 'Skill', 'Activity', ...names],
      ['', '', '', 'Class', ...visibleStudents.map(classOf)],
      ...visibleActs.map(a => [
        a.subject, a.category, a.skill, a.name,
        ...visibleStudents.map(s => getCell(s.id, a.id)?.level || ''),
      ]),
    ]
    const wsMatrix = XLSX.utils.aoa_to_sheet(matrix)
    wsMatrix['!cols'] = [{ wch: 20 }, { wch: 24 }, { wch: 28 }, { wch: 34 }, ...names.map(() => ({ wch: 14 }))]

    // Sheet 2: every logged record behind the matrix
    const visIds = new Set(visibleStudents.map(s => s.id))
    const actIds = new Set(visibleActs.map(a => a.id))
    const byId = Object.fromEntries(students.map(s => [s.id, s]))
    const detailRows = progress
      .filter(r => visIds.has(r.student_id) && actIds.has(r.activity_id) && (term === 'Latest' || r.term === term))
      .sort((a, b) =>
        natural(byId[a.student_id]?.name, byId[b.student_id]?.name) ||
        natural(a.subject_name, b.subject_name) ||
        natural(a.category_name, b.category_name) ||
        natural(a.activity_name, b.activity_name) ||
        natural(a.term, b.term))
      .map(r => ({
        'Student':   byId[r.student_id]?.name || r.student_name || '',
        'Class':     r.class_id || '',
        'Grade':     r.grade || '',
        'Subject':   r.subject_name || '',
        'Category':  r.category_name || '',
        'Skill':     r.skill_name || '',
        'Activity':  r.activity_name || '',
        'Term':      r.term || '',
        'Level':     r.level || '',
        'Level Meaning': LEVEL_FULL[r.level] || '',
        'Total Practice Count': r.total_practice_count ?? '',
        'Dates Logged': Array.isArray(r.dates) ? [...r.dates].sort().map(fmtDate).join(', ') : '',
        'Last Updated': r.updated_at ? new Date(r.updated_at).toLocaleDateString('en-IN') : '',
      }))
    const wsDetail = XLSX.utils.json_to_sheet(detailRows)
    wsDetail['!cols'] = [
      { wch: 24 }, { wch: 8 }, { wch: 8 }, { wch: 20 }, { wch: 24 }, { wch: 28 },
      { wch: 34 }, { wch: 6 }, { wch: 6 }, { wch: 20 }, { wch: 14 }, { wch: 36 }, { wch: 14 },
    ]

    // Sheet 3: one line per student
    const summaryRows = visibleStudents.map(s => {
      const st = studentStats[s.id] || {}
      return {
        'Student': s.name,
        'Class': classOf(s),
        'Grade': s.grade,
        'M': st.M || 0, 'A': st.A || 0, 'R': st.R || 0, 'P': st.P || 0, 'NA': st.NA || 0,
        'Activities Logged': st.logged || 0,
        'Average Score (1-4)': st.scored ? Number(st.avg.toFixed(2)) : '',
        'Overall Stage': st.scored ? stageOf(st.avg) : 'Not started',
      }
    })
    const wsSummary = XLSX.utils.json_to_sheet(summaryRows)
    wsSummary['!cols'] = [{ wch: 24 }, { wch: 8 }, { wch: 8 }, { wch: 5 }, { wch: 5 }, { wch: 5 }, { wch: 5 }, { wch: 5 }, { wch: 16 }, { wch: 18 }, { wch: 14 }]

    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, wsMatrix,  'Checklist')
    XLSX.utils.book_append_sheet(wb, wsDetail,  'Details')
    XLSX.utils.book_append_sheet(wb, wsSummary, 'Student Summary')
    const scope = role === 'teacher' ? myClass : classFilter
    XLSX.writeFile(wb, `Checklist_${scope}_${grade}_${term}_${new Date().toISOString().split('T')[0]}.xlsx`)
  }

  // ── Matrix: students as columns ─────────────────────────────────────────────
  const thSticky = { position: 'sticky', background: '#F7FAFC', borderBottom: '1px solid #E2E8F0' }
  const cornerStyle = {
    ...thSticky, top: 0, left: 0, zIndex: 6, minWidth: 260, textAlign: 'left',
    padding: '8px 12px', fontSize: 11, color: '#718096', textTransform: 'uppercase', letterSpacing: .8,
    borderRight: '1px solid #E2E8F0',
  }

  const renderColsMatrix = () => {
    const span = visibleStudents.length + 1
    const showSubj = subjectFilter === 'All'
    return (
      <table style={{ borderCollapse: 'separate', borderSpacing: 0, fontSize: 12 }}>
        <thead>
          <tr>
            <th style={cornerStyle}>Activity</th>
            {visibleStudents.map(s => (
              <th key={s.id}
                onClick={() => setDetail({ type: 'student', id: s.id })}
                title={`${s.name}${classOf(s) ? ' · ' + classOf(s) : ''}`}
                style={{ ...thSticky, top: 0, zIndex: 3, width: 32, minWidth: 32, padding: '8px 2px', cursor: 'pointer', verticalAlign: 'bottom' }}>
                <div style={{
                  writingMode: 'vertical-rl', transform: 'rotate(180deg)', height: 130,
                  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  fontSize: 11, fontWeight: 600, color: '#2D3748', margin: '0 auto',
                }}>{s.name}</div>
                {role === 'admin' && classFilter === 'All' && (
                  <div style={{ fontSize: 9, color: '#A0AEC0', marginTop: 4 }}>{classOf(s)}</div>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {visibleTree.map(sub => (
            <Fragment key={sub.id}>
              {showSubj && (
                <tr>
                  <td colSpan={span} style={{ padding: 0, background: 'rgba(59,191,178,.14)', borderBottom: '1px solid #E2E8F0' }}>
                    <div style={{ position: 'sticky', left: 0, display: 'inline-flex', alignItems: 'center', gap: 8, padding: '8px 12px' }}>
                      <span onClick={() => toggleCollapse('sub:' + sub.id)} style={{ cursor: 'pointer', color: TEAL, width: 14 }}>
                        {collapsed.has('sub:' + sub.id) ? '▸' : '▾'}
                      </span>
                      <span onClick={() => setDetail({ type: 'group', subjectId: sub.id, label: sub.name })}
                        style={{ cursor: 'pointer', fontWeight: 700, fontSize: 13, color: '#2a7a74' }}
                        title="Click for subject breakdown">
                        {sub.name}
                      </span>
                    </div>
                  </td>
                </tr>
              )}
              {!collapsed.has('sub:' + sub.id) && sub.categories.map(cat => (
                <Fragment key={cat.id}>
                  <tr>
                    <td colSpan={span} style={{ padding: 0, background: '#F7FAFC', borderBottom: '1px solid #EDF2F7' }}>
                      <div style={{ position: 'sticky', left: 0, display: 'inline-flex', alignItems: 'center', gap: 8, padding: '6px 12px' }}>
                        <span onClick={() => toggleCollapse('cat:' + cat.id)} style={{ cursor: 'pointer', color: '#A0AEC0', width: 14 }}>
                          {collapsed.has('cat:' + cat.id) ? '▸' : '▾'}
                        </span>
                        <span onClick={() => setDetail({ type: 'group', subjectId: sub.id, categoryId: cat.id, label: `${sub.name} › ${cat.name}` })}
                          style={{ cursor: 'pointer', fontWeight: 600, fontSize: 12, color: '#4A5568' }}
                          title="Click for category breakdown">
                          {cat.name}
                        </span>
                      </div>
                    </td>
                  </tr>
                  {!collapsed.has('cat:' + cat.id) && cat.skills.map(sk => (
                    <Fragment key={sk.id}>
                      <tr>
                        <td colSpan={span} style={{ padding: 0, borderBottom: '1px solid #F7FAFC' }}>
                          <div style={{ position: 'sticky', left: 0, display: 'inline-block', padding: '5px 12px 3px 34px', fontSize: 11, fontWeight: 700, color: '#2a7a74' }}>
                            🎯 {sk.name}
                          </div>
                        </td>
                      </tr>
                      {sk.activities.map(a => (
                        <tr key={a.id}>
                          <td
                            onClick={() => setDetail({ type: 'activity', id: a.id })}
                            title="Click to see every student on this activity"
                            style={{
                              position: 'sticky', left: 0, zIndex: 2, background: 'white', cursor: 'pointer',
                              padding: '5px 12px 5px 44px', minWidth: 260, maxWidth: 320, color: '#2D3748',
                              borderBottom: '1px solid #F1F5F9', borderRight: '1px solid #E2E8F0',
                            }}>
                            {a.name}
                          </td>
                          {visibleStudents.map(s => (
                            <td key={s.id} style={{ padding: 2, textAlign: 'center', borderBottom: '1px solid #F1F5F9' }}>
                              <CellBox rec={getCell(s.id, a.id)} />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </Fragment>
                  ))}
                </Fragment>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
    )
  }

  // ── Matrix: students as rows ────────────────────────────────────────────────
  const renderRowsMatrix = () => {
    const showSubj = subjectFilter === 'All'
    const rowsInHead = showSubj ? 3 : 2
    const topFor = (i) => i * 30
    const groupTh = (key, label, colSpan, top, onClick, bg) => (
      <th key={key} colSpan={colSpan} onClick={onClick} title={label}
        style={{
          ...thSticky, top, zIndex: 4, height: 30, background: bg, cursor: 'pointer',
          padding: '0 8px', fontSize: 11, fontWeight: 700, color: '#2D3748',
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
          borderRight: '1px solid #E2E8F0', maxWidth: 40 * colSpan,
        }}>{label}</th>
    )
    const countActs = (nodes) => nodes.reduce((n, x) => n + x.skills.reduce((m, sk) => m + sk.activities.length, 0), 0)

    return (
      <table style={{ borderCollapse: 'separate', borderSpacing: 0, fontSize: 12 }}>
        <thead>
          <tr>
            <th rowSpan={rowsInHead} style={{ ...cornerStyle, minWidth: 200 }}>Student</th>
            {showSubj
              ? visibleTree.map(sub => groupTh(
                  'sub' + sub.id, sub.name, countActs(sub.categories), topFor(0),
                  () => setDetail({ type: 'group', subjectId: sub.id, label: sub.name }),
                  'rgba(59,191,178,.16)'))
              : visibleTree.flatMap(sub => sub.categories.map(cat => groupTh(
                  'cat' + cat.id, cat.name, countActs([cat]), topFor(0),
                  () => setDetail({ type: 'group', subjectId: sub.id, categoryId: cat.id, label: `${sub.name} › ${cat.name}` }),
                  '#EDF2F7')))}
          </tr>
          {showSubj && (
            <tr>
              {visibleTree.flatMap(sub => sub.categories.map(cat => groupTh(
                'cat' + cat.id, cat.name, countActs([cat]), topFor(1),
                () => setDetail({ type: 'group', subjectId: sub.id, categoryId: cat.id, label: `${sub.name} › ${cat.name}` }),
                '#EDF2F7')))}
            </tr>
          )}
          <tr>
            {visibleActs.map(a => (
              <th key={a.id}
                onClick={() => setDetail({ type: 'activity', id: a.id })}
                title={`${a.skill} › ${a.name}`}
                style={{ ...thSticky, top: topFor(rowsInHead - 1), zIndex: 3, width: 32, minWidth: 32, padding: '8px 2px', cursor: 'pointer', verticalAlign: 'bottom' }}>
                <div style={{
                  writingMode: 'vertical-rl', transform: 'rotate(180deg)', height: 150,
                  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  fontSize: 11, color: '#2D3748', margin: '0 auto',
                }}>{a.name}</div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {visibleStudents.map(s => (
            <tr key={s.id}>
              <td
                onClick={() => setDetail({ type: 'student', id: s.id })}
                title="Click for this student's full record"
                style={{
                  position: 'sticky', left: 0, zIndex: 2, background: 'white', cursor: 'pointer',
                  padding: '5px 12px', minWidth: 200, color: '#2D3748', fontWeight: 500,
                  borderBottom: '1px solid #F1F5F9', borderRight: '1px solid #E2E8F0',
                }}>
                {s.name}
                {role === 'admin' && classFilter === 'All' && (
                  <span style={{ fontSize: 10, color: '#A0AEC0', marginLeft: 6 }}>{classOf(s)}</span>
                )}
              </td>
              {visibleActs.map(a => (
                <td key={a.id} style={{ padding: 2, textAlign: 'center', borderBottom: '1px solid #F1F5F9' }}>
                  <CellBox rec={getCell(s.id, a.id)} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    )
  }

  // ── Detail drawer ───────────────────────────────────────────────────────────
  const detailStudent = detail?.type === 'student' ? students.find(s => s.id === detail.id) : null

  const studentRecs = useMemo(() => {
    if (detail?.type !== 'student') return []
    return progress
      .filter(r => r.student_id === detail.id && (term === 'Latest' || r.term === term))
      .sort((a, b) =>
        natural(a.subject_name, b.subject_name) ||
        natural(a.category_name, b.category_name) ||
        natural(a.skill_name, b.skill_name) ||
        natural(a.activity_name, b.activity_name) ||
        natural(a.term, b.term))
  }, [detail, progress, term])

  const actInfo = detail?.type === 'activity' ? allActsFull.find(a => a.id === detail.id) : null

  const groupActs = useMemo(() => {
    if (detail?.type !== 'group') return []
    const sub = curriculum.find(s => s.id === detail.subjectId)
    if (!sub) return []
    const scoped = detail.categoryId
      ? { ...sub, categories: (sub.categories || []).filter(c => c.id === detail.categoryId) }
      : sub
    return flattenTree([scoped])
  }, [detail, curriculum])

  const groupData = useMemo(() => {
    if (detail?.type !== 'group') return { rows: [], totals: {} }
    const totals = { M: 0, A: 0, R: 0, P: 0, NA: 0 }
    const rows = visibleStudents.map(s => {
      const c = { M: 0, A: 0, R: 0, P: 0, NA: 0 }
      let w = 0, n = 0
      groupActs.forEach(a => {
        const rec = lookupCell(cellMap, term, s.id, a.id)
        if (!rec) return
        c[rec.level] = (c[rec.level] || 0) + 1
        totals[rec.level] = (totals[rec.level] || 0) + 1
        if (WEIGHT[rec.level]) { w += WEIGHT[rec.level]; n++ }
      })
      return { student: s, c, n, avg: n ? w / n : 0 }
    })
    rows.sort((a, b) => {
      if (!a.n && !b.n) return natural(a.student.name, b.student.name)
      if (!a.n) return 1
      if (!b.n) return -1
      return a.avg - b.avg || natural(a.student.name, b.student.name)
    })
    return { rows, totals }
  }, [detail, groupActs, visibleStudents, cellMap, term])

  const renderDrawerBody = () => {
    // Student
    if (detail.type === 'student' && detailStudent) {
      const st = studentStats[detailStudent.id] || {}
      const bySubject = {}
      studentRecs.forEach(r => {
        const sKey = r.subject_name || 'Other'
        const cKey = r.category_name || 'Other'
        bySubject[sKey] = bySubject[sKey] || {}
        bySubject[sKey][cKey] = bySubject[sKey][cKey] || []
        bySubject[sKey][cKey].push(r)
      })
      return (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14 }}>
            <GradeBadge grade={detailStudent.grade} />
            <span style={{ fontSize: 12, color: '#718096' }}>Class {classOf(detailStudent)}</span>
            {st.scored > 0 && (
              <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#4A5568' }}>
                Overall <LevelBox level={stageOf(st.avg)} /> <span style={{ color: '#A0AEC0' }}>avg {st.avg.toFixed(1)}/4</span>
              </span>
            )}
          </div>
          <DistributionBar totals={st} />

          <div style={{ fontSize: 11, fontWeight: 700, color: '#718096', textTransform: 'uppercase', letterSpacing: .8, margin: '22px 0 8px' }}>
            Activities logged {term === 'Latest' ? '(all terms)' : `(${term})`}
          </div>
          {studentRecs.length === 0 && (
            <div style={{ fontSize: 13, color: '#A0AEC0' }}>Nothing logged yet for this selection.</div>
          )}
          {Object.entries(bySubject).map(([subj, cats]) => (
            <div key={subj} style={{ marginBottom: 14 }}>
              <div style={{ fontWeight: 700, fontSize: 13, color: '#2a7a74', marginBottom: 4 }}>{subj}</div>
              {Object.entries(cats).map(([cat, recs]) => (
                <div key={cat} style={{ marginLeft: 8, marginBottom: 8 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: '#4A5568', marginBottom: 3 }}>{cat}</div>
                  {recs.map(r => {
                    const last = lastDateOf(r.dates)
                    return (
                      <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0 4px 8px', borderBottom: '1px solid #F7FAFC' }}>
                        <LevelBox level={r.level} />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 12, color: '#2D3748' }}>{r.activity_name}</div>
                          <div style={{ fontSize: 10, color: '#A0AEC0' }}>
                            {r.skill_name} · {r.term} · {r.total_practice_count ?? 0}x practised{last ? ` · last ${fmtDate(last)}` : ''}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          ))}

          <div style={{ fontSize: 11, fontWeight: 700, color: '#718096', textTransform: 'uppercase', letterSpacing: .8, margin: '22px 0 8px' }}>
            Teacher observations
          </div>
          {notesLoading ? <Spinner size={22} /> : notes.length === 0 ? (
            <div style={{ fontSize: 13, color: '#A0AEC0' }}>No observations recorded yet.</div>
          ) : notes.map(n => (
            <div key={n.id} style={{ background: 'rgba(59,191,178,.06)', border: '1px solid rgba(59,191,178,.2)', borderRadius: 10, padding: '8px 12px', marginBottom: 8 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#2a7a74' }}>
                {n.month || 'No month'}{n.subject_name ? ` · ${n.subject_name}` : ''}
              </div>
              <div style={{ fontSize: 12, color: '#4A5568', lineHeight: 1.6, marginTop: 2 }}>{n.note}</div>
            </div>
          ))}
        </>
      )
    }

    // Activity
    if (detail.type === 'activity' && actInfo) {
      const groups = { P: [], R: [], A: [], M: [], NA: [] }
      const notLogged = []
      visibleStudents.forEach(s => {
        const rec = getCell(s.id, actInfo.id)
        if (rec && groups[rec.level]) groups[rec.level].push({ s, rec })
        else notLogged.push(s)
      })
      return (
        <>
          <div style={{ fontSize: 12, color: '#718096', marginBottom: 14, lineHeight: 1.6 }}>
            {actInfo.subject} › {actInfo.category} › <b style={{ color: '#2a7a74' }}>{actInfo.skill}</b>
          </div>
          <DistributionBar totals={Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.length]))} />
          {['P', 'R', 'A', 'M', 'NA'].map(l => groups[l].length > 0 && (
            <div key={l} style={{ marginTop: 18 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                <LevelBox level={l} />
                <span style={{ fontSize: 12, fontWeight: 600, color: '#4A5568' }}>{LEVEL_FULL[l]}</span>
                <span style={{ fontSize: 12, color: '#A0AEC0' }}>({groups[l].length})</span>
              </div>
              {groups[l].map(({ s, rec }) => {
                const last = lastDateOf(rec.dates)
                return (
                  <div key={s.id} onClick={() => setDetail({ type: 'student', id: s.id })}
                    style={{ display: 'flex', justifyContent: 'space-between', padding: '5px 8px', borderBottom: '1px solid #F7FAFC', cursor: 'pointer', fontSize: 12, color: '#2D3748' }}>
                    <span>{s.name}{role === 'admin' && classFilter === 'All' ? <span style={{ color: '#A0AEC0' }}> · {classOf(s)}</span> : null}</span>
                    <span style={{ color: '#A0AEC0', fontSize: 11 }}>{rec.count}x{last ? ` · ${fmtDate(last)}` : ''} · {rec.term}</span>
                  </div>
                )
              })}
            </div>
          ))}
          <div style={{ marginTop: 20 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: '#718096', textTransform: 'uppercase', letterSpacing: .8, marginBottom: 6 }}>
              Not logged yet ({notLogged.length})
            </div>
            <div style={{ fontSize: 12, color: '#A0AEC0', lineHeight: 1.8 }}>
              {notLogged.length ? notLogged.map(s => s.name).join(', ') : 'Every student has been logged.'}
            </div>
          </div>
        </>
      )
    }

    // Subject or category
    if (detail.type === 'group') {
      const { rows, totals } = groupData
      return (
        <>
          <div style={{ fontSize: 12, color: '#718096', marginBottom: 12 }}>
            {groupActs.length} activities · {visibleStudents.length} students · sorted with the lowest average first
          </div>
          <DistributionBar totals={totals} />
          <div style={{ marginTop: 18 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr repeat(4, 30px) 40px', gap: 4, fontSize: 10, fontWeight: 700, color: '#A0AEC0', padding: '0 8px 6px' }}>
              <span>STUDENT</span>
              {['M', 'A', 'R', 'P'].map(l => <span key={l} style={{ textAlign: 'center', color: LEVEL_COLORS[l] }}>{l}</span>)}
              <span style={{ textAlign: 'center' }}>STAGE</span>
            </div>
            {rows.map(({ student, c, n, avg }) => (
              <div key={student.id} onClick={() => setDetail({ type: 'student', id: student.id })}
                style={{ display: 'grid', gridTemplateColumns: '1fr repeat(4, 30px) 40px', gap: 4, alignItems: 'center', padding: '6px 8px', borderBottom: '1px solid #F7FAFC', cursor: 'pointer', fontSize: 12, color: '#2D3748' }}>
                <span>{student.name}{role === 'admin' && classFilter === 'All' ? <span style={{ color: '#A0AEC0', fontSize: 10 }}> · {classOf(student)}</span> : null}</span>
                {['M', 'A', 'R', 'P'].map(l => (
                  <span key={l} style={{ textAlign: 'center', color: c[l] ? '#2D3748' : '#E2E8F0', fontWeight: c[l] ? 700 : 400 }}>{c[l]}</span>
                ))}
                <span style={{ display: 'flex', justifyContent: 'center' }}>
                  {n ? <LevelBox level={stageOf(avg)} size={20} /> : <span style={{ fontSize: 10, color: '#CBD5E0' }}>–</span>}
                </span>
              </div>
            ))}
          </div>
        </>
      )
    }
    return null
  }

  const drawerTitle = () => {
    if (detail.type === 'student')  return detailStudent?.name || 'Student'
    if (detail.type === 'activity') return actInfo?.name || 'Activity'
    return detail.label || 'Breakdown'
  }
  const drawerKicker = () =>
    detail.type === 'student' ? 'Student record' : detail.type === 'activity' ? 'Activity' : 'Breakdown'

  // ── Page ────────────────────────────────────────────────────────────────────
  const busy = loadingCurr || loadingProg
  const subtitle = role === 'teacher'
    ? `${myClass || ''} · ${visibleStudents.length} ${grade || ''} students`
    : `${visibleStudents.length} ${grade || ''} students${classFilter !== 'All' ? ' in ' + classFilter : ' across all classes'}`

  return (
    <div>
      <PageHeader
        role={role}
        title="Class Checklist"
        subtitle={subtitle}
        action={
          <button className="btn-primary" onClick={exportExcel} disabled={busy || loadingBase}>
            📥 Download Excel
          </button>
        }
      />

      {error && <div className="error-box" style={{ marginBottom: 14 }}>{error}</div>}

      {loadingBase ? <Spinner center /> : students.length === 0 ? (
        <EmptyState icon="🎓" message={role === 'teacher'
          ? 'No students in your class yet. Ask your admin to add them.'
          : 'No students added yet.'} />
      ) : (
        <>
          {/* Grade tabs */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 14, background: 'rgba(255,255,255,.5)', padding: 4, borderRadius: 12, width: 'fit-content' }}>
            {GRADES.map(g => {
              const n = students.filter(s => s.grade === g).length
              return (
                <div key={g} className={`tab ${grade === g ? 'active' : ''}`}
                  onClick={() => n && setGrade(g)} style={{ opacity: n ? 1 : .4, cursor: n ? 'pointer' : 'not-allowed' }}>
                  {g} <span style={{ fontSize: 11, opacity: .8 }}>({n})</span>
                </div>
              )
            })}
          </div>

          {/* Filters */}
          <div className="glass" style={{ borderRadius: 14, padding: 14, marginBottom: 14 }}>
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
              {role === 'admin' && (
                <div>
                  <label className="form-label">Class</label>
                  <select className="form-select" style={{ width: 'auto', minWidth: 110 }}
                    value={classFilter} onChange={e => setClassFilter(e.target.value)}>
                    <option value="All">All classes</option>
                    {classOptions.map(c => <option key={c}>{c}</option>)}
                  </select>
                </div>
              )}
              <div>
                <label className="form-label">Subject</label>
                <select className="form-select" style={{ width: 'auto', minWidth: 160 }}
                  value={subjectFilter} onChange={e => setSubjectFilter(e.target.value)}>
                  <option value="All">All subjects</option>
                  {curriculum.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
              <div>
                <label className="form-label">Term</label>
                <select className="form-select" style={{ width: 'auto', minWidth: 110 }}
                  value={term} onChange={e => setTerm(e.target.value)}>
                  {TERMS.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
                </select>
              </div>
              <div>
                <label className="form-label">Order students by</label>
                <select className="form-select" style={{ width: 'auto', minWidth: 170 }}
                  value={sortBy} onChange={e => setSortBy(e.target.value)}>
                  <option value="name">Name (A to Z)</option>
                  {role === 'admin' && <option value="class">Class, then name</option>}
                  <option value="attention">Needs attention first</option>
                  <option value="best">Most progressed first</option>
                </select>
              </div>
              <div style={{ minWidth: 170 }}>
                <label className="form-label">Find student</label>
                <input className="form-input" placeholder="Type a name..." value={search}
                  onChange={e => setSearch(e.target.value)} />
              </div>
              <div>
                <label className="form-label">Layout</label>
                <div style={{ display: 'flex', gap: 4, background: 'rgba(255,255,255,.6)', padding: 3, borderRadius: 10 }}>
                  <div className={`tab ${orientation === 'cols' ? 'active' : ''}`} style={{ padding: '6px 12px', fontSize: 12 }}
                    onClick={() => setOrientation('cols')}>Students across</div>
                  <div className={`tab ${orientation === 'rows' ? 'active' : ''}`} style={{ padding: '6px 12px', fontSize: 12 }}
                    onClick={() => setOrientation('rows')}>Students down</div>
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 16, marginTop: 12, flexWrap: 'wrap', alignItems: 'center' }}>
              <label style={{ fontSize: 12, color: '#4A5568', display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                <input type="checkbox" checked={hideEmpty} onChange={e => setHideEmpty(e.target.checked)} />
                Hide activities nobody has been logged on
              </label>
              {orientation === 'cols' && (
                <>
                  <button className="btn-ghost" style={{ padding: '4px 12px', fontSize: 12 }} onClick={collapseAllCategories}>Collapse categories</button>
                  <button className="btn-ghost" style={{ padding: '4px 12px', fontSize: 12 }} onClick={() => setCollapsed(new Set())}>Expand all</button>
                </>
              )}
              <div style={{ marginLeft: 'auto', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                {['M', 'A', 'R', 'P'].map(l => (
                  <span key={l} style={{ fontSize: 11, color: '#718096', display: 'flex', alignItems: 'center', gap: 4 }}>
                    <LevelBox level={l} size={16} /> {LEVEL_FULL[l]}
                  </span>
                ))}
                <span style={{ fontSize: 11, color: '#A0AEC0' }}>Blank = not logged</span>
              </div>
            </div>
          </div>

          {/* Matrix */}
          <div className="glass" style={{ borderRadius: 16, overflow: 'hidden' }}>
            <div style={{ overflow: 'auto', maxHeight: 'calc(100vh - 400px)', minHeight: 280, background: 'white' }}>
              {busy ? <Spinner center /> :
                curriculum.length === 0 ? (
                  <EmptyState icon="📚" message={`No curriculum set up for ${grade} yet.`} />
                ) : visibleStudents.length === 0 ? (
                  <EmptyState icon="🔍" message="No students match the current filters." />
                ) : visibleActs.length === 0 ? (
                  <EmptyState icon="📭" message="No activities to show. Try turning off 'Hide activities nobody has been logged on'." />
                ) : orientation === 'cols' ? renderColsMatrix() : renderRowsMatrix()}
            </div>
          </div>
          <div style={{ fontSize: 11, color: '#A0AEC0', marginTop: 8 }}>
            {visibleStudents.length} students · {visibleActs.length} activities · click a student, subject, category or activity name for details
          </div>
        </>
      )}

      {/* Detail drawer */}
      {detail && (
        <>
          <div onClick={() => setDetail(null)}
            style={{ position: 'fixed', inset: 0, background: 'rgba(45,55,72,.18)', zIndex: 55 }} />
          <div style={{
            position: 'fixed', top: 0, right: 0, bottom: 0, width: 'min(460px, 100vw)', zIndex: 60,
            background: 'rgba(255,255,255,.98)', boxShadow: '-8px 0 32px rgba(45,55,72,.18)',
            display: 'flex', flexDirection: 'column',
          }}>
            <div style={{ padding: '18px 22px 12px', borderBottom: '1px solid #EDF2F7', display: 'flex', alignItems: 'flex-start', gap: 10 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="screen-label" style={{ marginBottom: 2 }}>{drawerKicker()}</div>
                <div style={{ fontFamily: 'Playfair Display', fontSize: 20, fontWeight: 700, color: '#2D3748', lineHeight: 1.3 }}>
                  {drawerTitle()}
                </div>
              </div>
              <button onClick={() => setDetail(null)}
                style={{ background: 'none', border: 'none', fontSize: 24, cursor: 'pointer', color: '#A0AEC0', lineHeight: 1 }}>×</button>
            </div>
            <div style={{ padding: '16px 22px 28px', overflowY: 'auto', flex: 1 }}>
              {renderDrawerBody()}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
