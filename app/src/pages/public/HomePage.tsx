import {
  ArrowRight,
  BellRing,
  BookOpen,
  Building2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Compass,
  FileCheck2,
  GraduationCap,
  Landmark,
  MapPin,
  Menu,
  Route,
  Send,
  ShieldCheck,
  Sparkles,
  Target,
  Users,
  X,
} from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import cessLogo from '../../assets/cess-logo.png'
import heroImg from '../../assets/hero-documents.jpg'
import msunLogo from '../../assets/msun-logo.png'
import { useSession } from '../../app/session'
import { homeFor } from '../../app/nav'
import { Logo } from '../../components/Logo'
import { ButtonLink, cn } from '../../components/ui'
import { useDb } from '../../data/store'

interface NavItem {
  id: string
  label: string
  shortLabel?: string
  href: string
}

const NAV_ITEMS: NavItem[] = [
  { id: 'home', label: 'Home', href: '#' },
  { id: 'how-it-works', label: 'How It Works', shortLabel: 'Steps', href: '#how-it-works' },
  { id: 'documents', label: 'Documents You Can Request', shortLabel: 'Documents', href: '#documents' },
  { id: 'faculty-syllabi', label: 'Faculty & Syllabi', shortLabel: 'Faculty', href: '#faculty-syllabi' },
  { id: 'about-cess', label: 'About CESS', shortLabel: 'About', href: '#about-cess' },
]

const TRAVEL_ORDER_STAGES = [
  'Now with the College Secretary',
  'Now with the Chairperson',
  'Now with the College Dean',
  'Now with the Chancellor',
  'Ready to collect',
] as const

const TRAVEL_ORDER_STAGE_MS = 3000

/**
 * Exact traced route segments on hero-documents.jpg (1200 x 896):
 *  - Stage 0 (Secretary): Building 1 (top-left, beside folders) (440, 348)
 *  - Stage 1 (Chairperson): Building 1 -> Building 2 (top-right) (806, 315)
 *  - Stage 2 (College Dean): Building 2 -> center route -> Building 3 (bottom-left) (508, 600)
 *  - Stage 3 (Chancellor): Building 3 -> Building 4 (bottom-right, grad cap) (810, 656)
 *  - Stage 4 (Ready to collect): Building 4 -> return along main route -> Building 1 (440, 348)
 */
const HERO_ROUTE_SEGMENTS = [
  {
    d: 'M 440 348 C 470 368 506 368 535 349 C 562 333 586 319 610 307 C 642 289 672 289 703 307 C 725 319 745 331 764 341 C 780 331 792 323 806 315',
    durationMs: 2000,
  },
  {
    d: 'M 806 315 C 792 323 780 331 764 341 C 824 370 822 398 784 417 C 760 429 744 438 725 447 C 676 471 628 494 580 517 C 560 527 544 536 526 545 C 489 565 489 590 508 600',
    durationMs: 2200,
  },
  {
    d: 'M 508 600 C 518 605 524 608 528 610 C 546 620 564 631 581 640 C 600 652 618 664 634 674 C 678 701 726 701 764 681 C 781 672 796 664 810 656',
    durationMs: 1900,
  },
  {
    d: 'M 810 656 C 796 664 781 672 764 681 C 726 701 678 701 634 674 C 618 664 600 652 581 640 C 564 631 546 620 528 610 C 524 608 518 605 508 600 C 489 590 489 565 526 545 C 544 536 560 527 580 517 C 628 494 676 471 725 447 C 744 438 760 429 784 417 C 822 398 824 370 764 341 C 745 331 725 319 703 307 C 672 289 642 289 610 307 C 586 319 562 333 535 349 C 506 368 470 368 440 348',
    durationMs: 2500,
  },
] as const

const HERO_STAGE_STOPS: readonly { x: number; y: number }[] = [
  { x: 440, y: 348 },
  { x: 806, y: 315 },
  { x: 508, y: 600 },
  { x: 810, y: 656 },
  { x: 440, y: 348 },
]

const REDUCED_MOTION_CENTER = { x: 652, y: 483 }

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
}

function HeroDocumentJourney() {
  const uid = useId()
  const [reducedMotion, setReducedMotion] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(prefers-reduced-motion: reduce)').matches : false,
  )
  const [activeStage, setActiveStage] = useState<number>(() => (reducedMotion ? 2 : 0))

  const segmentPathRefs = useRef<(SVGPathElement | null)[]>([])
  const activeTrailRef = useRef<SVGPathElement | null>(null)
  const envelopeGroupRef = useRef<SVGGElement | null>(null)
  const hasMountedRef = useRef(false)

  // Listen to OS reduced-motion preference & run single synced stage clock
  useEffect(() => {
    if (typeof window === 'undefined') return
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    let timerId: number | undefined

    const syncClock = (isReduced: boolean) => {
      if (timerId !== undefined) window.clearInterval(timerId)
      if (isReduced) return
      timerId = window.setInterval(() => {
        setActiveStage((prev) => (prev + 1) % TRAVEL_ORDER_STAGES.length)
      }, TRAVEL_ORDER_STAGE_MS)
    }

    syncClock(media.matches)
    const handleChange = (event: MediaQueryListEvent) => {
      setReducedMotion(event.matches)
      setActiveStage(event.matches ? 2 : 0)
      syncClock(event.matches)
    }

    media.addEventListener('change', handleChange)
    return () => {
      if (timerId !== undefined) window.clearInterval(timerId)
      media.removeEventListener('change', handleChange)
    }
  }, [])

  // Animate the isometric envelope along the exact SVG route segment synced to activeStage
  useEffect(() => {
    const group = envelopeGroupRef.current
    const trail = activeTrailRef.current
    if (!group) return

    if (reducedMotion) {
      group.setAttribute('transform', `translate(${REDUCED_MOTION_CENTER.x}, ${REDUCED_MOTION_CENTER.y})`)
      if (trail) {
        trail.removeAttribute('d')
        trail.style.opacity = '0'
      }
      return
    }

    // Stage 0 rests at Building 1 (top-left), which is also where Stage 4's return ends seamlessly
    if (activeStage === 0) {
      const stop = HERO_STAGE_STOPS[0]
      group.setAttribute('transform', `translate(${stop.x}, ${stop.y})`)
      if (trail) {
        trail.style.opacity = '0'
      }
      hasMountedRef.current = true
      return
    }

    const segmentIndex = activeStage - 1
    const pathEl = segmentPathRefs.current[segmentIndex]
    const segment = HERO_ROUTE_SEGMENTS[segmentIndex]
    if (!pathEl || !segment) return

    const totalLength = pathEl.getTotalLength()
    const duration = segment.durationMs

    // Skip tween only if somehow landing directly on non-zero stage before mount
    if (!hasMountedRef.current) {
      hasMountedRef.current = true
      const endPt = pathEl.getPointAtLength(totalLength)
      group.setAttribute('transform', `translate(${endPt.x.toFixed(1)}, ${endPt.y.toFixed(1)})`)
      return
    }

    if (trail) {
      trail.setAttribute('d', segment.d)
      trail.setAttribute('stroke-dasharray', `${totalLength}`)
      trail.setAttribute('stroke-dashoffset', `${totalLength}`)
      trail.style.opacity = '0.85'
    }

    let rafId = 0
    let startTime: number | null = null

    const step = (now: number) => {
      if (startTime === null) startTime = now
      const elapsed = now - startTime
      const progress = Math.min(elapsed / duration, 1)
      const eased = easeInOutCubic(progress)
      const dist = eased * totalLength
      const pt = pathEl.getPointAtLength(dist)

      group.setAttribute('transform', `translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`)

      if (trail) {
        trail.setAttribute('stroke-dashoffset', `${(totalLength - dist).toFixed(1)}`)
        if (progress > 0.85) {
          const fade = Math.max(0, (1 - progress) / 0.15)
          trail.style.opacity = `${(0.85 * fade).toFixed(2)}`
        }
      }

      if (progress < 1) {
        rafId = window.requestAnimationFrame(step)
      } else if (trail) {
        trail.style.opacity = '0'
      }
    }

    rafId = window.requestAnimationFrame(step)
    return () => {
      window.cancelAnimationFrame(rafId)
    }
  }, [activeStage, reducedMotion])

  const startPos = reducedMotion
    ? REDUCED_MOTION_CENTER
    : activeStage === 0
      ? HERO_STAGE_STOPS[0]
      : HERO_STAGE_STOPS[activeStage - 1]
  const activeStop = reducedMotion ? REDUCED_MOTION_CENTER : HERO_STAGE_STOPS[activeStage]
  const isReadyStage = activeStage === TRAVEL_ORDER_STAGES.length - 1

  const bodyGradId = `${uid}-env-body`
  const flapGradId = `${uid}-env-flap`
  const rimGradId = `${uid}-env-rim`
  const badgeGradId = `${uid}-env-badge`
  const readyGradId = `${uid}-env-ready`

  return (
    <div className="relative mx-auto mb-6 lg:mb-0 w-full max-w-lg lg:max-w-none">
      {/* Outer Glow & Card Container */}
      <div className="relative overflow-hidden rounded-3xl sm:rounded-[2.25rem] bg-white p-2.5 sm:p-4 shadow-2xl ring-1 ring-white/20">
        <div className="relative overflow-hidden rounded-2xl sm:rounded-[1.75rem]">
          <img
            src={heroImg}
            alt="Illustration of documents travelling along a path between college offices"
            className="block w-full object-cover"
            width={1200}
            height={896}
          />

          {/* 1:1 Responsive SVG Overlay locked to hero-documents.jpg (1200 x 896) */}
          <svg
            viewBox="0 0 1200 896"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            className="pointer-events-none absolute inset-0 h-full w-full"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id={rimGradId} x1="-42" y1="-88" x2="36" y2="-10" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#ECE3FE" />
                <stop offset="100%" stopColor="#D4C0F7" />
              </linearGradient>
              <linearGradient id={bodyGradId} x1="-36" y1="-10" x2="36" y2="-88" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#6B3EC0" />
                <stop offset="55%" stopColor="#8A61D4" />
                <stop offset="100%" stopColor="#9A73DF" />
              </linearGradient>
              <linearGradient id={flapGradId} x1="-34" y1="-54" x2="34" y2="-88" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#D7C4F9" />
                <stop offset="100%" stopColor="#C1A5F0" />
              </linearGradient>
              <linearGradient id={badgeGradId} x1="25" y1="-100" x2="45" y2="-74" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#7A52D4" />
                <stop offset="100%" stopColor="#5630A8" />
              </linearGradient>
              <linearGradient id={readyGradId} x1="25" y1="-100" x2="45" y2="-74" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#22C55E" />
                <stop offset="100%" stopColor="#15803D" />
              </linearGradient>
            </defs>

            {/* Hidden geometry paths used for exact arc-length motion sampling */}
            <g opacity="0">
              {HERO_ROUTE_SEGMENTS.map((seg, idx) => (
                <path
                  key={idx}
                  ref={(el) => {
                    segmentPathRefs.current[idx] = el
                  }}
                  d={seg.d}
                />
              ))}
            </g>

            {/* Soft glowing progress trail following the moving envelope */}
            <path
              ref={activeTrailRef}
              stroke={isReadyStage ? '#16A34A' : '#5B3A99'}
              strokeWidth="4.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity="0"
            />

            {/* Subtle pulsing checkpoint ring at the active building entrance */}
            {!reducedMotion && (
              <ellipse
                key={`pulse-${activeStage}`}
                cx={activeStop.x}
                cy={activeStop.y}
                rx="16"
                ry="9.5"
                stroke={isReadyStage ? '#16A34A' : '#6B3EC0'}
                strokeWidth="2.5"
                fill="none"
                className="animate-route-pulse"
              />
            )}

            {/* Moving Isometric 3D Envelope */}
            <g
              ref={envelopeGroupRef}
              transform={`translate(${startPos.x}, ${startPos.y})`}
            >
              {/* Soft isometric ground shadow anchored on the purple road */}
              <ellipse
                cx="5"
                cy="2"
                rx="30"
                ry="10"
                fill="#7A52D4"
                className="animate-envelope-shadow"
              />

              {/* Floating envelope body */}
              <g transform="scale(0.84)">
                <g className="animate-envelope-bob">
                {/* 3D Left & Top Beveled Rim */}
                <path
                  d="M -41 -13 L -41 -52 Q -41 -58 -35 -61 L 30 -93 Q 36 -96 39 -92 L 35 -87 L -33 -52 L -33 -9 Z"
                  fill={`url(#${rimGradId})`}
                />

                {/* Main Isometric Envelope Body */}
                <path
                  d="M -35 -54 L 33 -88 Q 37 -90 37 -85 L 37 -47 Q 37 -42 33 -40 L -33 -7 Q -37 -5 -37 -10 L -37 -49 Q -37 -52 -35 -54 Z"
                  fill={`url(#${bodyGradId})`}
                />

                {/* Bottom Diagonal Fold Creases */}
                <path
                  d="M -34 -9 L -7 -45 M 34 -42 L 10 -55"
                  stroke="#532B9C"
                  strokeWidth="2.8"
                  strokeLinecap="round"
                  opacity="0.72"
                />

                {/* Subtle Underside Shadow beneath the V-Flap */}
                <path
                  d="M -35 -51 L 0 -39 Q 3 -38 5 -41 L 35 -85 L 35 -81 L 5 -36 Q 2 -33 -2 -35 L -35 -48 Z"
                  fill="#492290"
                  opacity="0.48"
                />

                {/* Top Triangular V-Flap */}
                <path
                  d="M -35 -53 L 33 -87 Q 36 -88 35 -85 L 4 -41 Q 2 -38 -2 -39 L -35 -51 Q -37 -52 -35 -53 Z"
                  fill={`url(#${flapGradId})`}
                />

                {/* Crisp Specular Highlight along Top Bevel */}
                <path
                  d="M -35 -54 L 31 -87"
                  stroke="#FFFFFF"
                  strokeOpacity="0.65"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />

                {/* 3D Notification Sphere Badge (Purple while routing -> Green checkmark when Ready to collect) */}
                <g>
                  <ellipse
                    cx="32"
                    cy="-89"
                    rx="11.5"
                    ry="14.5"
                    transform="rotate(14 32 -89)"
                    fill={isReadyStage ? '#14532D' : '#3C1B80'}
                  />
                  <ellipse
                    cx="36"
                    cy="-88"
                    rx="11.5"
                    ry="14.5"
                    transform="rotate(14 36 -88)"
                    fill={`url(#${isReadyStage ? readyGradId : badgeGradId})`}
                  />
                  {isReadyStage && (
                    <polyline
                      points="30,-88 34.5,-83.5 42,-92.5"
                      stroke="#FFFFFF"
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      fill="none"
                    />
                  )}
                </g>
                </g>
              </g>
            </g>
          </svg>
        </div>
      </div>

      {/* Ready to collect badge */}
      <div
        className={cn(
          'absolute -top-3.5 right-3 sm:-top-4 sm:right-6 z-20 flex items-center gap-2 rounded-full bg-white px-3.5 py-1.5 sm:px-4 sm:py-2 shadow-lg ring-1 whitespace-nowrap animate-float transition-all duration-500',
          isReadyStage ? 'ring-[#16a34a]/45 shadow-[0_10px_28px_-6px_rgba(22,163,74,0.35)]' : 'ring-black/10',
        )}
      >
        <FileCheck2 className="size-4 shrink-0 text-[#16a34a]" aria-hidden="true" />
        <span className="text-xs sm:text-sm font-bold text-[#15803d]">Ready to collect</span>
      </div>

      {/* Travel Order progress card (synced with envelope route) */}
      <div className="absolute -bottom-6 left-2 sm:-bottom-7 sm:left-4 w-64 sm:w-72 max-w-[calc(100%-1rem)] rounded-2xl bg-white p-3.5 sm:p-4 shadow-xl ring-1 ring-black/5 animate-float [animation-delay:1.5s]">
        <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">TRAVEL ORDER</p>
        <div className="mt-1 overflow-hidden">
          <p
            key={activeStage}
            className="animate-status-text-in truncate text-sm font-bold text-slate-900"
          >
            {TRAVEL_ORDER_STAGES[activeStage]}
          </p>
        </div>
        <div className="mt-3 flex gap-1.5" aria-hidden="true">
          {TRAVEL_ORDER_STAGES.map((stage, index) => {
            const isCompleted = index < activeStage
            const isCurrent = index === activeStage
            return (
              <span
                key={stage}
                className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-slate-200"
              >
                <span
                  className={cn(
                    'block h-full w-full origin-left rounded-full bg-[#191970]',
                    isCurrent && 'animate-status-bar-fill',
                    isCompleted && 'scale-x-100',
                    !isCompleted && !isCurrent && 'scale-x-0 transition-transform duration-300 ease-out',
                  )}
                />
              </span>
            )
          })}
        </div>
      </div>
    </div>
  )
}

type AboutTab = 'vmgo' | 'programs' | 'units'
type UnitCode = 'DSEE' | 'DSSH' | 'MSUN-IDS'

interface CessUnit {
  code: UnitCode
  name: string
  role: string
  figureLabel: string
  dotClass: string
  badgeClass: string
  pillIdleClass: string
  pillActiveClass: string
  cardHighlightClass: string
  haloPrimaryClass: string
  haloSecondaryClass: string
  captionTextClass: string
}

const CESS_CORE_VALUES = [
  'Integrity',
  'Creativity',
  'Responsibility',
  'Godliness',
  'Socio-Cultural Sensitivity',
  'Environmental Sustainability',
]

const CESS_UNDERGRADUATE_PROGRAMS = [
  'Bachelor of Elementary Education',
  'Bachelor of Secondary Education major in English',
  'Bachelor of Secondary Education major in Mathematics',
  'Bachelor of Secondary Education major in Sciences',
]

const CESS_GRADUATE_PROGRAMS = [
  'Master of Science Education in General Science',
  'Master of Science Education in Secondary Mathematics',
]

const CESS_UNITS: CessUnit[] = [
  {
    code: 'DSEE',
    name: 'Department of Secondary and Elementary Education',
    role: 'Degree-granting department overseeing pre-service teacher education programs.',
    figureLabel: 'Light purple figure in the CESS seal',
    dotClass: 'bg-dsee-400',
    badgeClass: 'bg-dsee-50 text-dsee-700 ring-dsee-200',
    pillIdleClass: 'bg-white text-ink-700 ring-ink-200/80 hover:bg-dsee-50 hover:text-dsee-800 hover:ring-dsee-300',
    pillActiveClass: 'bg-dsee-50 text-dsee-800 ring-dsee-400 shadow-xs',
    cardHighlightClass: 'bg-dsee-50/75 ring-1 ring-inset ring-dsee-300/90',
    haloPrimaryClass: 'bg-dsee-300/60',
    haloSecondaryClass: 'bg-dsee-200/60',
    captionTextClass: 'text-dsee-700',
  },
  {
    code: 'DSSH',
    name: 'Department of Social Sciences and Humanities',
    role: 'Service course-providing department supporting general education across the campus.',
    figureLabel: 'Dark purple figure in the CESS seal',
    dotClass: 'bg-dssh-600',
    badgeClass: 'bg-dssh-50 text-dssh-700 ring-dssh-200',
    pillIdleClass: 'bg-white text-ink-700 ring-ink-200/80 hover:bg-dssh-50 hover:text-dssh-800 hover:ring-dssh-300',
    pillActiveClass: 'bg-dssh-50 text-dssh-800 ring-dssh-500 shadow-xs',
    cardHighlightClass: 'bg-dssh-50/75 ring-1 ring-inset ring-dssh-300/90',
    haloPrimaryClass: 'bg-dssh-300/55',
    haloSecondaryClass: 'bg-brand-200/65',
    captionTextClass: 'text-dssh-700',
  },
  {
    code: 'MSUN-IDS',
    name: 'MSUN-Integrated Developmental School',
    role: 'Laboratory High School serving Junior and Senior High School learners.',
    figureLabel: 'Rose pink figure in the CESS seal',
    dotClass: 'bg-ids-400',
    badgeClass: 'bg-ids-50 text-ids-700 ring-ids-200',
    pillIdleClass: 'bg-white text-ink-700 ring-ink-200/80 hover:bg-ids-50 hover:text-ids-800 hover:ring-ids-300',
    pillActiveClass: 'bg-ids-50 text-ids-800 ring-ids-400 shadow-xs',
    cardHighlightClass: 'bg-ids-50/75 ring-1 ring-inset ring-ids-300/90',
    haloPrimaryClass: 'bg-ids-300/55',
    haloSecondaryClass: 'bg-ids-200/60',
    captionTextClass: 'text-ids-700',
  },
]

const INITIAL_FACULTY_VISIBLE = 4

export function HomePage() {
  const { user } = useSession()
  const db = useDb()
  const studentTypes = db.documentTypes.filter((t) => t.audience === 'student')
  const facultyTypes = db.documentTypes.filter((t) => t.audience === 'faculty')
  const primary = user ? { to: homeFor(user.role), label: 'Go to My Dashboard' } : { to: '/sign-in', label: 'Sign In to DocuFlow' }

  const [activeNav, setActiveNav] = useState<string>(() => {
    if (typeof window !== 'undefined' && window.location.hash) {
      const h = window.location.hash.replace('#', '')
      if (['how-it-works', 'documents', 'faculty-syllabi', 'about-cess'].includes(h)) return h
    }
    return 'home'
  })
  const [showAllFaculty, setShowAllFaculty] = useState(false)
  const hasMoreFaculty = db.faculty.length > INITIAL_FACULTY_VISIBLE
  const visibleFaculty = showAllFaculty ? db.faculty : db.faculty.slice(0, INITIAL_FACULTY_VISIBLE)

  const toggleFacultyView = () => {
    if (showAllFaculty) {
      setShowAllFaculty(false)
      const section = document.getElementById('faculty-syllabi')
      if (section && section.getBoundingClientRect().top < 0) {
        section.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
    } else {
      setShowAllFaculty(true)
    }
  }
  const [showAboutDetails, setShowAboutDetails] = useState(false)
  const [aboutTab, setAboutTab] = useState<AboutTab>('vmgo')
  const [hoveredUnit, setHoveredUnit] = useState<UnitCode | null>(null)
  const [selectedUnit, setSelectedUnit] = useState<UnitCode | null>(null)
  const activeUnitCode = hoveredUnit ?? (showAboutDetails && aboutTab === 'units' ? selectedUnit : null)
  const activeUnit = CESS_UNITS.find((u) => u.code === activeUnitCode) ?? null

  const toggleAboutDetails = () => {
    if (showAboutDetails) {
      setShowAboutDetails(false)
      const section = document.getElementById('about-cess')
      if (section && section.getBoundingClientRect().top < 0) {
        section.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
    } else {
      setShowAboutDetails(true)
    }
  }

  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const mobileNavRef = useRef<HTMLDivElement | null>(null)
  const navRef = useRef<HTMLElement | null>(null)
  const itemRefs = useRef<Record<string, HTMLAnchorElement | null>>({})
  const [indicatorStyle, setIndicatorStyle] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  })

  // Prevent scrollspy from conflicting and shaking indicator during smooth programmatic scroll
  const isClickScrollingRef = useRef(false)
  const scrollTimeoutRef = useRef<number | null>(null)

  const activeNavItem = NAV_ITEMS.find((item) => item.id === activeNav) ?? NAV_ITEMS[0]

  const selectNav = (id: string) => {
    setActiveNav(id)
    setMobileNavOpen(false)
    isClickScrollingRef.current = true
    if (scrollTimeoutRef.current) clearTimeout(scrollTimeoutRef.current)
    scrollTimeoutRef.current = window.setTimeout(() => {
      isClickScrollingRef.current = false
    }, 1000)
  }

  useEffect(() => {
    return () => {
      if (scrollTimeoutRef.current) clearTimeout(scrollTimeoutRef.current)
    }
  }, [])

  useEffect(() => {
    const updateIndicator = () => {
      const el = itemRefs.current[activeNav]
      if (el && el.offsetWidth > 0) {
        setIndicatorStyle({
          left: el.offsetLeft,
          width: el.offsetWidth,
          ready: true,
        })
      } else {
        setIndicatorStyle((prev) => (prev.ready ? { left: 0, width: 0, ready: false } : prev))
      }
    }

    updateIndicator()
    const raf = requestAnimationFrame(updateIndicator)
    window.addEventListener('resize', updateIndicator)

    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined' && navRef.current) {
      observer = new ResizeObserver(updateIndicator)
      observer.observe(navRef.current)
      Object.values(itemRefs.current).forEach((el) => {
        if (el) observer?.observe(el)
      })
    }

    document.fonts?.ready.then(updateIndicator).catch(() => { })

    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', updateIndicator)
      observer?.disconnect()
    }
  }, [activeNav])

  useEffect(() => {
    if (!mobileNavOpen) return

    const handlePointerDown = (event: PointerEvent) => {
      if (mobileNavRef.current && !mobileNavRef.current.contains(event.target as Node)) {
        setMobileNavOpen(false)
      }
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileNavOpen(false)
    }

    document.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [mobileNavOpen])

  useEffect(() => {
    const handleResize = () => {
      if (window.innerWidth >= 466) {
        setMobileNavOpen(false)
      }
    }
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [])

  useEffect(() => {
    const handleScroll = () => {
      // Don't interrupt or shake while smooth scroll is in progress from a click
      if (isClickScrollingRef.current) return

      const scrollY = window.scrollY
      if (scrollY < 160) {
        setActiveNav('home')
        return
      }

      if (window.innerHeight + scrollY >= document.documentElement.scrollHeight - 24) {
        setActiveNav('about-cess')
        return
      }

      const threshold = Math.min(260, Math.round(window.innerHeight * 0.34))
      const sections = ['about-cess', 'faculty-syllabi', 'documents', 'how-it-works']
      for (const id of sections) {
        const el = document.getElementById(id)
        if (el) {
          const rect = el.getBoundingClientRect()
          if (rect.top <= threshold) {
            setActiveNav(id)
            return
          }
        }
      }

      setActiveNav('home')
    }

    handleScroll()
    window.addEventListener('scroll', handleScroll, { passive: true })
    window.addEventListener('resize', handleScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', handleScroll)
      window.removeEventListener('resize', handleScroll)
    }
  }, [])

  return (
    <div className="min-h-dvh bg-white overflow-x-clip">
      {/* Floating Sticky Top Navigation & Separate Sign In */}
      <div className="fixed top-3 sm:top-5 inset-x-0 z-40 flex flex-col items-center px-3 sm:px-6 pointer-events-none">
        <div
          ref={mobileNavRef}
          className="relative flex w-full max-w-full items-center justify-between min-[466px]:justify-center gap-2 sm:gap-3 lg:gap-4"
        >
          {/* Mobile Compact Section Switcher (<= 465px) */}
          <div className="pointer-events-auto min-[466px]:hidden min-w-0 flex-1 max-w-[calc(100%-6.25rem)]">
            <button
              type="button"
              aria-expanded={mobileNavOpen}
              aria-controls="mobile-home-nav"
              onClick={() => setMobileNavOpen((prev) => !prev)}
              className="flex w-full items-center justify-between gap-2 rounded-full bg-white/95 px-3.5 py-2 text-xs font-semibold text-slate-800 shadow-xl shadow-slate-900/10 ring-1 ring-slate-900/10 backdrop-blur-md transition-colors hover:bg-slate-50 cursor-pointer"
            >
              <span className="flex min-w-0 items-center gap-2">
                {mobileNavOpen ? (
                  <X className="size-4 shrink-0 text-[#191970]" aria-hidden="true" />
                ) : (
                  <Menu className="size-4 shrink-0 text-[#191970]" aria-hidden="true" />
                )}
                <span className="truncate font-bold text-[#191970]">{activeNavItem.label}</span>
              </span>
              <ChevronDown
                className={cn('size-3.5 shrink-0 text-slate-500 transition-transform duration-200', mobileNavOpen && 'rotate-180')}
                aria-hidden="true"
              />
            </button>

            {mobileNavOpen && (
              <nav
                id="mobile-home-nav"
                aria-label="Homepage sections"
                className="absolute left-0 right-0 top-full mt-2 max-h-[calc(100dvh-5rem)] overflow-y-auto rounded-2xl bg-white/95 p-1.5 shadow-2xl shadow-slate-900/15 ring-1 ring-slate-900/10 backdrop-blur-md animate-scale-in"
              >
                <ul className="space-y-0.5">
                  {NAV_ITEMS.map((item) => {
                    const isActive = activeNav === item.id
                    return (
                      <li key={item.id}>
                        <a
                          href={item.href}
                          onClick={(e) => {
                            selectNav(item.id)
                            if (item.id === 'home') {
                              e.preventDefault()
                              window.scrollTo({ top: 0, behavior: 'smooth' })
                              history.replaceState(null, '', ' ')
                            }
                          }}
                          className={cn(
                            'flex items-center justify-between rounded-xl px-3.5 py-2.5 text-sm font-semibold transition-colors',
                            isActive
                              ? 'bg-[#191970] text-white'
                              : 'text-slate-700 hover:bg-slate-100/80 hover:text-slate-900',
                          )}
                        >
                          <span>{item.label}</span>
                          {isActive && <span className="size-1.5 rounded-full bg-white/90" aria-hidden="true" />}
                        </a>
                      </li>
                    )
                  })}
                </ul>
              </nav>
            )}
          </div>

          {/* Lined-Up Navigation Bar with Animated Morphing Selection Indicator (> 465px) */}
          <header className="pointer-events-auto hidden min-[466px]:flex min-w-0 max-w-full items-center overflow-x-auto no-scrollbar rounded-full bg-white/95 p-1 sm:p-1.5 shadow-xl shadow-slate-900/10 ring-1 ring-slate-900/10 backdrop-blur-md">
            <nav ref={navRef} aria-label="Homepage" className="relative flex items-center gap-0.5 sm:gap-1 lg:gap-1.5">
              {/* Morphing / Sliding Selection Rounded Rectangle */}
              {indicatorStyle.ready && (
                <span
                  className="pointer-events-none absolute inset-y-0 left-0 rounded-full bg-[#191970] shadow-sm transition-[transform,width] duration-350 ease-[cubic-bezier(0.25,1,0.5,1)] motion-reduce:transition-none"
                  style={{
                    transform: `translate3d(${indicatorStyle.left}px, 0, 0)`,
                    width: `${indicatorStyle.width}px`,
                    willChange: 'transform, width',
                  }}
                  aria-hidden="true"
                />
              )}

              {NAV_ITEMS.map((item) => {
                const isActive = activeNav === item.id
                return (
                  <a
                    key={item.id}
                    ref={(el) => {
                      itemRefs.current[item.id] = el
                    }}
                    href={item.href}
                    onClick={(e) => {
                      selectNav(item.id)
                      if (item.id === 'home') {
                        e.preventDefault()
                        window.scrollTo({ top: 0, behavior: 'smooth' })
                        history.replaceState(null, '', ' ')
                      }
                    }}
                    className={cn(
                      'relative z-10 rounded-full px-2.5 sm:px-3 lg:px-4 py-1.5 lg:py-2 text-xs lg:text-sm font-semibold transition-colors duration-200 whitespace-nowrap shrink-0',
                      isActive
                        ? 'text-white'
                        : 'text-slate-700 hover:text-slate-900 hover:bg-slate-100/60',
                    )}
                  >
                    <span className={item.shortLabel ? 'hidden min-[800px]:inline' : ''}>{item.label}</span>
                    {item.shortLabel && <span className="min-[800px]:hidden">{item.shortLabel}</span>}
                  </a>
                )
              })}
            </nav>
          </header>

          {/* Separate Sign In Pill */}
          <div className="pointer-events-auto flex shrink-0 items-center">
            <Link
              to={user ? homeFor(user.role) : '/sign-in'}
              className="inline-flex items-center rounded-full bg-white/95 px-4 sm:px-5 lg:px-6 py-2 sm:py-2.5 text-xs lg:text-sm font-bold text-[#191970] shadow-xl shadow-slate-900/10 ring-1 ring-slate-900/10 backdrop-blur-md hover:bg-slate-50 hover:scale-[1.02] active:scale-[0.98] transition-all whitespace-nowrap"
            >
              {user ? 'Dashboard' : 'Sign In'}
            </Link>
          </div>
        </div>
      </div>

      {/* Hero & Top Navigation */}
      <section className="surface-brand-gradient relative overflow-hidden pb-20 pt-20 sm:pb-24 sm:pt-24 lg:pt-28 text-white">
        {/* Subtle dot matrix grid */}
        <div className="pointer-events-none absolute inset-0 opacity-[0.12] [background-image:radial-gradient(rgba(255,255,255,0.7)_1px,transparent_1px)] [background-size:22px_22px]" aria-hidden />

        {/* Living Aurora ambient moving glow orbs in official CESS department colors (IDS Pink, DSEE Lavender, DSSH Violet) */}
        <div className="pointer-events-none absolute -right-36 -top-36 size-[560px] rounded-full bg-dsee-300/45 blur-3xl animate-aurora-lavender" aria-hidden />
        <div className="pointer-events-none absolute -bottom-28 -left-28 size-[520px] rounded-full bg-ids-400/50 blur-3xl animate-aurora-pink" aria-hidden />
        <div className="pointer-events-none absolute right-1/3 top-1/2 size-[420px] -translate-y-1/2 rounded-full bg-dssh-500/40 blur-3xl animate-aurora-violet" aria-hidden />

        <div className="relative mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          {/* Centered Brand Emblem */}
          <div className="mx-auto mb-6 sm:mb-8 flex max-w-4xl items-center justify-center gap-2.5 sm:gap-6 md:gap-8 px-1 sm:px-2 text-center">
            <img
              src={msunLogo}
              alt="MSU Naawan Seal"
              className="size-12 sm:size-16 md:size-20 shrink-0 rounded-full drop-shadow-md object-contain"
            />
            <div className="flex min-w-0 flex-col items-center">
              <h1 className="text-xl sm:text-4xl md:text-[44px] font-black tracking-tight text-white leading-tight">
                CESS <span className="text-[#C4B5FD]">DocuFlow</span>
              </h1>
              <p className="mt-1 text-[10px] sm:text-xs md:text-[13px] font-bold tracking-[0.12em] sm:tracking-[0.18em] text-white/95 uppercase">
                Mindanao State University at Naawan
              </p>
              <p className="mt-0.5 text-xs sm:text-sm md:text-base font-medium text-[#c0b5f5]">
                College of Education and Social Sciences
              </p>
            </div>
            <img
              src={cessLogo}
              alt="CESS Seal"
              className="size-12 sm:size-16 md:size-20 shrink-0 rounded-full drop-shadow-md object-contain"
            />
          </div>

          {/* Subtle separator */}
          <div className="mx-auto max-w-6xl border-b border-white/10 mb-8 sm:mb-12" />

          {/* 2-Column Hero Content */}
          <div className="grid items-center gap-10 lg:grid-cols-[1.05fr_1fr] lg:gap-12 pb-6">
            <div className="min-w-0 space-y-5 text-left">
              <h2 className="font-display text-[1.9rem] sm:text-4xl lg:text-[50px] font-bold leading-[1.14] tracking-tight text-white">
                Know where<br />
                your document<br />
                is — without<br />
                <span className="bg-gradient-to-r from-[#DDD2FF] via-[#E4CBFA] to-[#F0C3E2] bg-clip-text text-transparent">
                  visiting the office.
                </span>
              </h2>
              <p className="max-w-xl text-sm sm:text-base lg:text-lg leading-relaxed text-indigo-100/90">
                Submit your document requests online, see which office is handling them right now, and get an email when your document is returned for correction or ready to collect.
              </p>
              <div className="flex flex-wrap items-center gap-3 sm:gap-4 pt-2">
                <Link
                  to="/sign-in"
                  className="inline-flex items-center gap-2 rounded-full bg-white px-5 sm:px-7 py-3 sm:py-3.5 text-sm sm:text-base font-bold text-[#191970] shadow-lg transition-transform hover:scale-[1.02] hover:bg-slate-50 active:scale-[0.98]"
                >
                  Sign In to DocuFlow
                  <ArrowRight className="size-4 text-[#191970]" />
                </Link>
                {user ? (
                  <Link
                    to={homeFor(user.role)}
                    className="inline-flex items-center rounded-full bg-white/10 px-5 sm:px-7 py-3 sm:py-3.5 text-sm sm:text-base font-semibold text-white ring-1 ring-white/20 backdrop-blur-md transition-colors hover:bg-white/15"
                  >
                    Go to My Dashboard
                  </Link>
                ) : (
                  <a
                    href="#how-it-works"
                    onClick={() => selectNav('how-it-works')}
                    className="inline-flex items-center rounded-full bg-white/10 px-5 sm:px-7 py-3 sm:py-3.5 text-sm sm:text-base font-semibold text-white ring-1 ring-white/20 backdrop-blur-md transition-colors hover:bg-white/15"
                  >
                    See How It Works
                  </a>
                )}
              </div>
            </div>

            <HeroDocumentJourney />
          </div>
        </div>
      </section>

      {/* How it works */}
      <section id="how-it-works" className="relative -mt-10 sm:-mt-12 scroll-mt-20 sm:scroll-mt-24">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="rounded-2xl sm:rounded-3xl bg-white p-5 shadow-raised ring-1 ring-ink-100 sm:p-8 lg:p-10">
            <div className="max-w-2xl">
              <p className="text-xs font-bold uppercase tracking-[0.1em] text-brand-600">How it works</p>
              <h2 className="mt-2 text-balance text-2xl font-extrabold text-brand-900 sm:text-3xl">From request to release, in four clear steps</h2>
              <p className="mt-3 text-sm sm:text-base text-ink-600">
                DocuFlow follows the College’s existing process. Offices still review and sign your document — DocuFlow simply shows you where it
                is and what happens next.
              </p>
            </div>
            <ol className="mt-8 sm:mt-10 grid gap-4 sm:gap-6 sm:grid-cols-2 lg:grid-cols-4">
              {[
                { icon: Send, title: 'Submit your request', body: 'Choose the document you need, attach the required files, and submit — no paper packet needed.' },
                { icon: ClipboardCheck, title: 'Requirements check', body: 'The College Secretary makes sure nothing is missing. If something is, you’ll be told exactly what to fix.' },
                { icon: Route, title: 'Office reviews', body: 'Your document moves to the Chairperson, the Dean, and any higher office it needs. You can see each step.' },
                { icon: BellRing, title: 'Collect your document', body: 'We email you when it’s ready. Pick up your signed document from the College Secretary.' },
              ].map((s, i) => (
                <li key={s.title} className="group relative rounded-2xl bg-brand-50/60 p-5 ring-1 ring-inset ring-brand-100 transition-all hover:-translate-y-1 hover:bg-white hover:shadow-card">
                  <span className="absolute right-4 top-4 sm:right-5 sm:top-5 font-display text-2xl sm:text-3xl font-semibold text-brand-200">{i + 1}</span>
                  <span className="grid size-11 place-items-center rounded-xl bg-brand-600 text-white shadow-brand transition-transform group-hover:scale-110">
                    <s.icon className="size-5" aria-hidden />
                  </span>
                  <h3 className="mt-4 font-bold text-ink-900">{s.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-ink-600">{s.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </section>

      {/* Who it's for */}
      <section className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20 lg:px-8">
        <div className="grid gap-4 sm:gap-5 md:grid-cols-3">
          {[
            { icon: Users, title: 'Students and faculty', body: 'Request documents, attach files, follow progress, and fix returned requests — all in one place.' },
            { icon: ShieldCheck, title: 'College Secretary', body: 'Check requirements, record each document once, send it to the right office, and see what’s delayed.' },
            { icon: Landmark, title: 'Reviewing offices', body: 'See documents waiting for you, oldest first, and endorse, approve, or return them with comments.' },
          ].map((c) => (
            <div key={c.title} className="rounded-2xl p-5 sm:p-6 ring-1 ring-ink-100 transition-all hover:shadow-card hover:ring-brand-200">
              <c.icon className="size-6 text-brand-600" aria-hidden />
              <h3 className="mt-4 text-lg font-bold text-ink-900">{c.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-ink-600">{c.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Document types */}
      <section id="documents" className="scroll-mt-20 sm:scroll-mt-24 bg-brand-50/70 py-14 sm:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="max-w-2xl">
            <p className="text-xs font-bold uppercase tracking-[0.1em] text-brand-600">Documents you can request</p>
            <h2 className="mt-2 text-2xl font-extrabold text-brand-900 sm:text-3xl">Common requests handled through DocuFlow</h2>
            <p className="mt-3 text-sm sm:text-base text-ink-600">After signing in, each request shows the exact files you need and where to get them.</p>
          </div>
          <div className="mt-8 sm:mt-10 grid gap-6 sm:gap-8 lg:grid-cols-2">
            {[
              { title: 'For students', items: studentTypes },
              { title: 'For faculty (CESS and IDS)', items: facultyTypes },
            ].map((g) => (
              <div key={g.title} className="rounded-2xl bg-white p-5 sm:p-6 shadow-card ring-1 ring-ink-100">
                <h3 className="font-bold text-brand-800">{g.title}</h3>
                <ul className="mt-4 divide-y divide-ink-100">
                  {g.items.map((t) => (
                    <li key={t.id} className="flex items-start gap-3 py-3">
                      <FileCheck2 className="mt-0.5 size-4 shrink-0 text-brand-500" aria-hidden />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-ink-900">{t.name}</p>
                        <p className="text-sm text-ink-600">{t.summary}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Faculty, Subject & Syllabus List (REQ-INFO-1..4) */}
      <section id="faculty-syllabi" className="mx-auto max-w-6xl scroll-mt-20 sm:scroll-mt-24 px-4 py-14 sm:px-6 sm:py-20 lg:px-8">
        <div className="max-w-2xl">
          <p className="text-xs font-bold uppercase tracking-[0.1em] text-brand-600">College Directory &amp; Syllabi</p>
          <h2 className="mt-2 text-2xl font-extrabold text-brand-900 sm:text-3xl">
            CESS &amp; IDS Faculty
          </h2>
          <p className="mt-3 text-sm sm:text-base text-ink-600">
            Browse faculty members across CESS and MSUN-IDS, view their assigned subjects, and sign in to access available course syllabi.
          </p>
        </div>
        <div className="mt-8 sm:mt-10 grid gap-5 sm:gap-6 md:grid-cols-2">
          {db.faculty.length === 0 && <p className="text-sm text-ink-600">No faculty listings are available.</p>}
          {visibleFaculty.map((fac) => (
            <div key={fac.id} className="min-w-0 rounded-2xl bg-white p-5 sm:p-6 shadow-card ring-1 ring-ink-100">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-base font-bold text-ink-900">{fac.name}</h3>
                  <p className="mt-0.5 text-xs text-ink-500">{fac.department}</p>
                </div>
              </div>
              {fac.subjects.length > 0 && (
                <ul className="mt-4 divide-y divide-ink-100">
                  {fac.subjects.map((sub) => (
                    <li key={sub.code} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                      <div className="flex min-w-0 items-start gap-2">
                        <BookOpen className="mt-0.5 size-4 shrink-0 text-brand-500" aria-hidden />
                        <span className="shrink-0 font-mono text-xs font-bold text-brand-800 pt-0.5">{sub.code}</span>
                        <span className="min-w-0 text-ink-800 break-words">{sub.title}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
        {hasMoreFaculty && (
          <div className="mt-8 flex flex-col items-center gap-2.5">
            <button
              type="button"
              aria-expanded={showAllFaculty}
              onClick={toggleFacultyView}
              className="inline-flex items-center gap-2 rounded-full bg-white px-6 py-2.5 text-sm font-semibold text-brand-700 shadow-card ring-1 ring-brand-200/80 transition-all hover:bg-brand-50 hover:text-brand-900 hover:ring-brand-300 active:scale-[0.98] cursor-pointer"
            >
              <span>{showAllFaculty ? 'See less' : 'See more'}</span>
              {showAllFaculty ? (
                <ChevronUp className="size-4 shrink-0" aria-hidden="true" />
              ) : (
                <ChevronDown className="size-4 shrink-0" aria-hidden="true" />
              )}
            </button>
            <p className="text-xs text-ink-500">
              Showing {visibleFaculty.length} of {db.faculty.length} faculty members
            </p>
          </div>
        )}
      </section>

      {/* About CESS */}
      <section
        id="about-cess"
        className="relative overflow-hidden scroll-mt-20 sm:scroll-mt-24 bg-brand-50/70 py-14 sm:py-20 lg:py-24"
      >
        {/* Whisper-subtle cropped seal watermark unifying the section */}
        <img
          src={cessLogo}
          alt=""
          aria-hidden="true"
          className="pointer-events-none select-none absolute -right-24 -bottom-24 size-[360px] sm:size-[440px] object-contain opacity-[0.035]"
        />

        <div className="relative z-10 mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          {/* Part 1: 12-Column Asymmetric Hero Emblem Showcase */}
          <div className="grid items-center gap-10 lg:grid-cols-12 lg:gap-12">
            {/* Left Column: Dominant Sculptural CESS Seal Stage */}
            <div className="flex flex-col items-center lg:col-span-5">
              <div className="relative flex items-center justify-center p-7 sm:p-9 lg:p-10">
                {/* Ambient luminous halo that shifts tint with the three unit figures */}
                <div className="pointer-events-none absolute inset-0" aria-hidden="true">
                  <div
                    className={cn(
                      'absolute -left-1 top-1 size-44 sm:size-52 lg:size-56 rounded-full blur-3xl transition-colors duration-500',
                      activeUnit ? activeUnit.haloPrimaryClass : 'bg-dsee-200/70',
                    )}
                  />
                  <div
                    className={cn(
                      'absolute -right-1 bottom-1 size-44 sm:size-52 lg:size-56 rounded-full blur-3xl transition-colors duration-500',
                      activeUnit ? activeUnit.haloSecondaryClass : 'bg-amber-200/60',
                    )}
                  />
                  <div
                    className={cn(
                      'absolute right-3 top-4 size-28 sm:size-32 rounded-full blur-2xl transition-colors duration-500',
                      activeUnit ? activeUnit.haloPrimaryClass : 'bg-ids-200/50',
                    )}
                  />
                </div>

                {/* Outer slow-orbiting dashed crest ring with the three official unit-color dots */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-1 sm:inset-2 rounded-full border border-dashed border-brand-300/80 animate-slow-orbit"
                >
                  <span className="absolute left-1/2 top-0 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-dsee-400 ring-2 ring-white shadow-xs" />
                  <span className="absolute left-[93.3%] top-[75%] size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-dssh-600 ring-2 ring-white shadow-xs" />
                  <span className="absolute left-[6.7%] top-[75%] size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ids-400 ring-2 ring-white shadow-xs" />
                </div>

                {/* Inner hairline concentric framing ring */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-4 sm:inset-5 lg:inset-6 rounded-full bg-white/45 ring-1 ring-brand-200/75 backdrop-blur-[2px]"
                />

                {/* Dominant CESS Official Seal Medallion */}
                <div className="relative z-10 rounded-full bg-white p-2.5 sm:p-3 shadow-2xl ring-1 ring-brand-200/80 transition-transform duration-500 ease-out hover:scale-[1.03]">
                  <img
                    src={cessLogo}
                    alt="College of Education and Social Sciences Official Seal"
                    className="size-48 sm:size-56 lg:size-64 rounded-full object-contain select-none"
                  />
                </div>

                {/* Overlapping Founding Year Ribbon */}
                <div className="absolute bottom-2 sm:bottom-3 left-1/2 z-20 -translate-x-1/2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-600 px-4 py-1.5 text-[11px] font-bold uppercase tracking-[0.14em] text-white shadow-brand ring-4 ring-white whitespace-nowrap">
                    <span className="size-1.5 rounded-full bg-amber-300" aria-hidden="true" />
                    Est. 2008
                  </span>
                </div>
              </div>

              {/* Interactive Three-Figures Seal Legend Pills */}
              <div className="mt-4 flex flex-col items-center">
                <div className="flex flex-wrap items-center justify-center gap-2" role="group" aria-label="Three CESS academic units represented in the seal">
                  {CESS_UNITS.map((unit) => {
                    const isHighlighted = activeUnitCode === unit.code
                    return (
                      <button
                        key={unit.code}
                        type="button"
                        aria-pressed={showAboutDetails && aboutTab === 'units' && selectedUnit === unit.code}
                        title={`Explore ${unit.name}`}
                        onMouseEnter={() => setHoveredUnit(unit.code)}
                        onMouseLeave={() => setHoveredUnit(null)}
                        onFocus={() => setHoveredUnit(unit.code)}
                        onBlur={() => setHoveredUnit(null)}
                        onClick={() => {
                          setSelectedUnit(unit.code)
                          setAboutTab('units')
                          setShowAboutDetails(true)
                        }}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold ring-1 ring-inset transition-all duration-200 cursor-pointer',
                          isHighlighted ? unit.pillActiveClass : unit.pillIdleClass,
                        )}
                      >
                        <span className={cn('size-2 rounded-full shrink-0', unit.dotClass)} aria-hidden="true" />
                        <span>{unit.code}</span>
                      </button>
                    )
                  })}
                </div>
                <p
                  className={cn(
                    'mt-2.5 min-h-[20px] max-w-xs text-center text-xs transition-colors duration-200',
                    activeUnit ? cn('font-semibold', activeUnit.captionTextClass) : 'text-ink-500',
                  )}
                >
                  {activeUnit ? activeUnit.name : 'Three figures in the seal · Select a unit to explore'}
                </p>
              </div>
            </div>

            {/* Right Column: Editorial Narrative & Institutional Signature */}
            <div className="lg:col-span-7">
              <p className="text-xs font-bold uppercase tracking-[0.12em] text-brand-600">
                About CESS · MSU at Naawan
              </p>
              <h2 className="mt-2.5 text-balance text-3xl font-extrabold tracking-tight text-brand-900 sm:text-4xl">
                College of Education and Social Sciences
              </h2>

              <div className="mt-5 border-l-4 border-brand-600 pl-4 py-0.5">
                <p className="font-display text-lg sm:text-xl font-bold tracking-tight text-brand-800">
                  “Teach. Inspire. Transcend”
                </p>
              </div>

              <p className="mt-5 max-w-2xl text-sm sm:text-base leading-relaxed text-ink-600">
                Established in 2008 as a bold expansion of MSU at Naawan beyond its founding fisheries mandate, CESS advances
                instruction, research, and extension—grounded in strong academic leadership, high licensure passing rates,
                and sustained community service.
              </p>

              {/* Clean 3-Metric Hairline Strip */}
              <dl className="mt-8 grid grid-cols-3 divide-x divide-brand-200/80 border-t border-brand-200/80 pt-6">
                <div className="pr-2 sm:pr-6">
                  <dt className="text-[11px] sm:text-xs font-semibold text-ink-500">Year Established</dt>
                  <dd className="mt-1 font-display text-xl sm:text-3xl font-extrabold text-brand-900">2008</dd>
                  <dd className="mt-0.5 hidden sm:block text-[11px] text-ink-500">MSU at Naawan</dd>
                </div>
                <div className="px-2 sm:px-6">
                  <dt className="text-[11px] sm:text-xs font-semibold text-ink-500">Degree Programs</dt>
                  <dd className="mt-1 font-display text-xl sm:text-3xl font-extrabold text-brand-900">6</dd>
                  <dd className="mt-0.5 hidden sm:block text-[11px] text-ink-500">4 Undergrad · 2 Grad</dd>
                </div>
                <div className="pl-2 sm:pl-6">
                  <dt className="text-[11px] sm:text-xs font-semibold text-ink-500">Academic Units</dt>
                  <dd className="mt-1 font-display text-xl sm:text-3xl font-extrabold text-brand-900">3</dd>
                  <dd className="mt-0.5 hidden sm:block text-[11px] text-ink-500">DSEE · DSSH · IDS</dd>
                </div>
              </dl>

              {/* Learn More / Show Less Toggle */}
              <div className="mt-7 flex flex-wrap items-center gap-3.5">
                <button
                  type="button"
                  aria-expanded={showAboutDetails}
                  aria-controls="about-cess-details"
                  onClick={toggleAboutDetails}
                  className={cn(
                    'inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-sm font-semibold transition-all active:scale-[0.98] cursor-pointer',
                    showAboutDetails
                      ? 'bg-white text-brand-700 shadow-card ring-1 ring-brand-200/80 hover:bg-brand-50 hover:text-brand-900 hover:ring-brand-300'
                      : 'bg-brand-600 text-white shadow-brand hover:bg-brand-700',
                  )}
                >
                  <span>{showAboutDetails ? 'Show Less' : 'Learn More'}</span>
                  {showAboutDetails ? (
                    <ChevronUp className="size-4 shrink-0" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="size-4 shrink-0" aria-hidden="true" />
                  )}
                </button>
                {!showAboutDetails && (
                  <span className="text-xs text-ink-500">
                    Vision &amp; mission, degree programs, and academic units
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Part 2: Expandable Segmented Tabs Explorer (revealed via Learn More) */}
          {showAboutDetails && (
            <div id="about-cess-details" className="mt-12 border-t border-brand-200/70 pt-8 animate-fade-up">
              <div
                role="tablist"
                aria-label="About CESS sections"
                className="flex w-full sm:inline-flex sm:w-auto flex-wrap gap-1.5 rounded-2xl bg-white p-1.5 shadow-card ring-1 ring-ink-100"
              >
                {(
                  [
                    { id: 'vmgo' as const, label: 'Vision & Mission', icon: Compass },
                    { id: 'programs' as const, label: 'Academic Programs', icon: GraduationCap },
                    { id: 'units' as const, label: 'Departments & Goals', icon: Building2 },
                  ]
                ).map(({ id, label, icon: Icon }) => {
                  const active = aboutTab === id
                  return (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setAboutTab(id)}
                      className={cn(
                        'inline-flex flex-1 sm:flex-initial items-center justify-center gap-2 rounded-xl px-3.5 sm:px-4 py-2 text-xs sm:text-sm font-semibold transition-all cursor-pointer whitespace-nowrap',
                        active
                          ? 'bg-brand-600 text-white shadow-sm'
                          : 'text-ink-600 hover:bg-brand-50/70 hover:text-brand-900',
                      )}
                    >
                      <Icon className="size-4 shrink-0" aria-hidden />
                      <span>{label}</span>
                    </button>
                  )
                })}
              </div>

              {/* Tab Panel 1: Vision, Mission & Core Values */}
              {aboutTab === 'vmgo' && (
                <div role="tabpanel" className="mt-6 space-y-5">
                  <div className="grid gap-6 md:grid-cols-2">
                    <div className="rounded-2xl bg-white p-6 shadow-card ring-1 ring-ink-100">
                      <div className="flex items-center gap-3">
                        <span className="grid size-10 place-items-center rounded-xl bg-brand-600 text-white shadow-brand">
                          <Compass className="size-5" aria-hidden />
                        </span>
                        <h3 className="text-lg font-bold text-brand-900">Vision</h3>
                      </div>
                      <p className="mt-4 text-sm sm:text-base leading-relaxed text-ink-700">
                        A premier college in Northern Mindanao committed to the holistic development of professionals.
                      </p>
                    </div>

                    <div className="rounded-2xl bg-white p-6 shadow-card ring-1 ring-ink-100">
                      <div className="flex items-center gap-3">
                        <span className="grid size-10 place-items-center rounded-xl bg-brand-600 text-white shadow-brand">
                          <Target className="size-5" aria-hidden />
                        </span>
                        <h3 className="text-lg font-bold text-brand-900">Mission</h3>
                      </div>
                      <p className="mt-4 text-sm sm:text-base leading-relaxed text-ink-700">
                        To produce graduates who are equipped with knowledge, skills, and competencies in quality teacher
                        education imbued with the core values of godliness, socio-cultural sensitivity, and environmental
                        sustainability.
                      </p>
                    </div>
                  </div>

                  <div className="rounded-2xl bg-white px-6 py-5 shadow-card ring-1 ring-ink-100">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex items-center gap-2 text-sm font-bold text-brand-900 shrink-0">
                        <Sparkles className="size-4 text-brand-600" aria-hidden />
                        <span>Core Values</span>
                      </div>
                      <ul className="flex flex-wrap gap-2">
                        {CESS_CORE_VALUES.map((value) => (
                          <li
                            key={value}
                            className="rounded-full bg-brand-50 px-3.5 py-1 text-xs font-semibold text-brand-800 ring-1 ring-inset ring-brand-200/80"
                          >
                            {value}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </div>
              )}

              {/* Tab Panel 2: Academic Programs */}
              {aboutTab === 'programs' && (
                <div role="tabpanel" className="mt-6 grid gap-6 md:grid-cols-2">
                  <div className="rounded-2xl bg-white p-6 shadow-card ring-1 ring-ink-100">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-bold text-brand-800">Undergraduate Programs</h3>
                      <span className="rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-semibold text-brand-700 ring-1 ring-inset ring-brand-200/80">
                        {CESS_UNDERGRADUATE_PROGRAMS.length} Programs
                      </span>
                    </div>
                    <ul className="mt-4 divide-y divide-ink-100">
                      {CESS_UNDERGRADUATE_PROGRAMS.map((program) => (
                        <li key={program} className="flex items-start gap-3 py-3 text-sm font-medium text-ink-900">
                          <GraduationCap className="mt-0.5 size-4 shrink-0 text-brand-500" aria-hidden />
                          <span>{program}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="flex flex-col justify-between rounded-2xl bg-white p-6 shadow-card ring-1 ring-ink-100">
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="font-bold text-brand-800">Graduate Programs</h3>
                        <span className="rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-semibold text-brand-700 ring-1 ring-inset ring-brand-200/80">
                          {CESS_GRADUATE_PROGRAMS.length} Programs
                        </span>
                      </div>
                      <ul className="mt-4 divide-y divide-ink-100">
                        {CESS_GRADUATE_PROGRAMS.map((program) => (
                          <li key={program} className="flex items-start gap-3 py-3 text-sm font-medium text-ink-900">
                            <GraduationCap className="mt-0.5 size-4 shrink-0 text-brand-500" aria-hidden />
                            <span>{program}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="mt-6 rounded-xl bg-brand-50/70 p-4 ring-1 ring-inset ring-brand-100">
                      <p className="text-xs font-bold uppercase tracking-wider text-brand-700">Three Core Functions</p>
                      <p className="mt-1 text-sm text-ink-600">
                        CESS upholds <strong className="text-ink-900">Instruction</strong>,{' '}
                        <strong className="text-ink-900">Research</strong>, and{' '}
                        <strong className="text-ink-900">Extension</strong>—providing equal opportunity and access to quality
                        pre-service and graduate teacher education.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* Tab Panel 3: Departments, Units & Goals */}
              {aboutTab === 'units' && (
                <div role="tabpanel" className="mt-6 grid gap-6 lg:grid-cols-2">
                  <div className="rounded-2xl bg-white p-6 shadow-card ring-1 ring-ink-100">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-bold text-brand-800">Departments &amp; Laboratory School</h3>
                      <span className="text-xs text-ink-500">Color-coded to the CESS seal</span>
                    </div>
                    <ul className="mt-4 space-y-2.5">
                      {CESS_UNITS.map((unit) => {
                        const isSelected = selectedUnit === unit.code
                        return (
                          <li key={unit.code}>
                            <button
                              type="button"
                              aria-pressed={isSelected}
                              onClick={() => setSelectedUnit((prev) => (prev === unit.code ? null : unit.code))}
                              onMouseEnter={() => setHoveredUnit(unit.code)}
                              onMouseLeave={() => setHoveredUnit(null)}
                              className={cn(
                                'w-full rounded-xl p-3.5 text-left transition-all duration-200 cursor-pointer',
                                isSelected
                                  ? unit.cardHighlightClass
                                  : 'bg-ink-50/50 ring-1 ring-inset ring-ink-100 hover:bg-white hover:ring-brand-200',
                              )}
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={cn(
                                    'inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 font-mono text-xs font-bold ring-1 ring-inset',
                                    unit.badgeClass,
                                  )}
                                >
                                  <span className={cn('size-1.5 rounded-full', unit.dotClass)} aria-hidden="true" />
                                  {unit.code}
                                </span>
                                <p className="text-sm font-semibold text-ink-900">{unit.name}</p>
                              </div>
                              <p className="mt-1.5 text-sm text-ink-600">{unit.role}</p>
                              <p className={cn('mt-1 text-[11px] font-medium', unit.captionTextClass)}>
                                {unit.figureLabel}
                              </p>
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  </div>

                  <div className="rounded-2xl bg-white p-6 shadow-card ring-1 ring-ink-100 space-y-5">
                    <div>
                      <h3 className="font-bold text-brand-800">College Goals</h3>
                      <ol className="mt-3 space-y-2.5 text-sm leading-relaxed text-ink-600 list-decimal pl-5 marker:font-semibold marker:text-brand-700">
                        <li>
                          Produce highly competent teachers who will provide leadership in various disciplines through quality
                          instruction, research, and extension.
                        </li>
                        <li>
                          Enable graduates to meet the demands of their social environment and diverse cultures as productive
                          agents of change for global competitiveness.
                        </li>
                      </ol>
                    </div>

                    <div className="border-t border-ink-100 pt-5">
                      <h3 className="font-bold text-brand-800">Objectives</h3>
                      <ol className="mt-3 space-y-2.5 text-sm leading-relaxed text-ink-600 list-decimal pl-5 marker:font-semibold marker:text-brand-700">
                        <li>
                          Produce competent and globally responsive professionals committed to integrity, godliness,
                          socio-cultural sensitivity, and environmental sustainability.
                        </li>
                        <li>
                          Establish local, national, and international linkages relevant to the teaching profession.
                        </li>
                      </ol>
                    </div>
                  </div>
                </div>
              )}

              <div className="mt-8 flex justify-center">
                <button
                  type="button"
                  onClick={toggleAboutDetails}
                  className="inline-flex items-center gap-2 rounded-full bg-white px-5 py-2 text-xs sm:text-sm font-semibold text-brand-700 shadow-card ring-1 ring-brand-200/80 transition-all hover:bg-brand-50 hover:text-brand-900 hover:ring-brand-300 active:scale-[0.98] cursor-pointer"
                >
                  <span>Show Less</span>
                  <ChevronUp className="size-4 shrink-0" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* CTA */}
      <section className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20 lg:px-8">
        <div className="surface-brand-gradient relative overflow-hidden rounded-2xl sm:rounded-3xl px-6 py-10 text-center sm:px-16 sm:py-12 text-white shadow-xl">
          <div className="pointer-events-none absolute -left-20 -top-20 size-72 rounded-full bg-dssh-500/40 blur-2xl animate-aurora-violet" aria-hidden />
          <div className="pointer-events-none absolute -bottom-20 -right-20 size-72 rounded-full bg-ids-400/45 blur-2xl animate-aurora-pink" aria-hidden />
          <div className="pointer-events-none absolute inset-0 opacity-[0.12] [background-image:radial-gradient(rgba(255,255,255,0.7)_1px,transparent_1px)] [background-size:22px_22px]" aria-hidden />
          <h2 className="relative text-balance font-display text-2xl sm:text-3xl font-semibold text-white">Ready to submit or check a request?</h2>
          <p className="relative mx-auto mt-3 max-w-xl text-sm sm:text-base text-indigo-100/90">Sign in with your MSU at Naawan email address.</p>
          <div className="relative mt-7 flex justify-center">
            <ButtonLink to={primary.to} size="lg" iconRight={ArrowRight} className="bg-white !text-[#191970] shadow-md hover:!bg-slate-100">
              {primary.label}
            </ButtonLink>
          </div>
        </div>
      </section>

      <footer className="border-t border-ink-100">
        <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 text-sm text-ink-600 sm:flex-row sm:items-center sm:justify-between sm:px-6 sm:py-10 lg:px-8">
          <div>
            <Logo />
            <p className="mt-3 max-w-sm">
              Serving the College of Education and Social Sciences and the MSU at Naawan Integrated Development School (MSUN-IDS).
            </p>
          </div>
          <div className="space-y-1.5">
            <p className="flex items-center gap-2">
              <MapPin className="size-4 text-brand-500" aria-hidden /> Pedro Pagalan St., Poblacion, Naawan, Misamis Oriental 9023
            </p>
            <p className="text-xs text-ink-500">DocuFlow records and tracks documents. Approvals and signatures remain with the designated offices.</p>
          </div>
        </div>
      </footer>
    </div>
  )
}
