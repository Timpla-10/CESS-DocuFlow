import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
  X,
} from 'lucide-react'
import { useEffect, useId, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { homeFor } from '../../app/nav'
import { useSession } from '../../app/session'
import { Logo } from '../../components/Logo'
import { useToast } from '../../components/Toast'
import { ButtonLink, Callout, cn } from '../../components/ui'
import {
  IDS_PRINCIPAL_DEPARTMENT,
  IDS_PRINCIPAL_ORIGIN,
  MESSAGES,
  REGISTRATION_DEPARTMENT_LABELS,
  REGISTRATION_DEPARTMENT_OPTIONS,
  REGISTRATION_ROLES,
  UNIT_SCHOOL_LABEL,
  friendlyError,
} from '../../content/language'
import { api } from '../../data/store'
import type { Origin, Role } from '../../data/types'
import {
  clearRememberedCredential,
  loadRememberedCredential,
  readRememberMePref,
  readRememberedEmail,
  saveRememberedCredential,
} from '../../lib/rememberedCredentials'

/**
 * Right-panel visual: Smooth purple organic wave (#7C3AED -> #581C87) curving
 * seamlessly into the white card, topped with a multi-layered 3D isometric
 * illustration of academic documents, routing folder, and translucent sheets.
 */
function IsometricDocumentsPanel() {
  return (
    <div className="relative hidden min-h-dvh w-full select-none items-center justify-center lg:flex" aria-hidden="true">
      {/* Underlying Wave Rim & Ambient Glow SVG + ObjectBoundingBox ClipPath */}
      <svg
        viewBox="0 0 640 680"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="absolute inset-0 h-full w-full"
        preserveAspectRatio="none"
      >
        <defs>
          {/* ClipPath matching the exact organic wave contour */}
          <clipPath id="cessWaveClip" clipPathUnits="objectBoundingBox">
            <path d="M 0.706 0 C 0.422 0.068, 0.294 0.232, 0.291 0.426 C 0.288 0.618, 0.284 0.750, 0.191 0.868 C 0.131 0.941, 0.056 0.982, 0.0125 1 L 1 1 L 1 0 Z" />
          </clipPath>

          {/* Fallback wave gradient matching surface-brand-gradient (Midnight Blue: #191970 -> #111452 -> #0A0B33) */}
          <linearGradient id="cessWaveMain" x1="180" y1="0" x2="640" y2="680" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#191970" />
            <stop offset="50%" stopColor="#111452" />
            <stop offset="100%" stopColor="#0A0B33" />
          </linearGradient>

          {/* Secondary outer wave rim gradient with CESS royal purple glow */}
          <linearGradient id="cessWaveRim" x1="140" y1="0" x2="540" y2="680" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#8E5CCB" stopOpacity="0.65" />
            <stop offset="55%" stopColor="#6E3BBF" stopOpacity="0.52" />
            <stop offset="100%" stopColor="#191970" stopOpacity="0.65" />
          </linearGradient>

          {/* Soft ambient purple glow on the white surface behind the 3D stack */}
          <radialGradient id="ambientWhiteGlow" cx="0.5" cy="0.5" r="0.5">
            <stop offset="0%" stopColor="#6E3BBF" stopOpacity="0.18" />
            <stop offset="50%" stopColor="#191970" stopOpacity="0.06" />
            <stop offset="88%" stopColor="#FFFFFF" stopOpacity="0" />
            <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* Ambient lavender glow fading to 0 well inside the SVG bounds */}
        <ellipse cx="250" cy="355" rx="210" ry="195" fill="url(#ambientWhiteGlow)" />

        {/* Secondary translucent purple wave border (matches reference image rim) */}
        <path
          d="M 425 0 C 245 42, 168 152, 166 285 C 164 415, 165 505, 108 585 C 72 636, 26 666, 0 680 L 640 680 L 640 0 Z"
          fill="url(#cessWaveRim)"
        />

        {/* Primary deep Midnight Blue wave base */}
        <path
          d="M 452 0 C 270 46, 188 158, 186 290 C 184 420, 182 510, 122 590 C 84 640, 36 668, 8 680 L 640 680 L 640 0 Z"
          fill="url(#cessWaveMain)"
        />
      </svg>

      {/* Clipped surface-brand-gradient + 22px dot grid with moving CESS aurora lighting */}
      <div
        className="surface-brand-gradient pointer-events-none absolute inset-0 overflow-hidden"
        style={{ clipPath: 'url(#cessWaveClip)' }}
      >
        <div
          className="absolute inset-0 opacity-[0.08] [background-image:radial-gradient(var(--color-white)_1px,transparent_1px)] [background-size:22px_22px]"
        />
        <div className="absolute -bottom-32 -right-32 size-[460px] rounded-full bg-dssh-500/40 blur-2xl animate-aurora-violet" />
        <div className="absolute -top-24 -left-24 size-[400px] rounded-full bg-ids-400/50 blur-2xl animate-aurora-pink" />
        <div className="absolute top-1/3 right-10 size-[360px] rounded-full bg-dsee-300/40 blur-2xl animate-aurora-lavender" />
      </div>

      {/* 3D Isometric Floating Documents Composition (aspect-preserved overlay) */}
      <div className="pointer-events-none relative z-10 flex w-full items-center justify-center px-4">
        <svg
          viewBox="0 0 640 640"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className="w-full max-w-[720px] overflow-visible drop-shadow-[0_28px_44px_rgba(20,8,42,0.45)]"
        >
          <defs>
            {/* Translucent Frosted Glass Sheets (Bottom Layers) */}
            <linearGradient id="frostedSheetDeep" x1="80" y1="460" x2="520" y2="585" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#DDD6FE" stopOpacity="0.42" />
              <stop offset="45%" stopColor="#46207F" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#200E3E" stopOpacity="0.42" />
            </linearGradient>

            <linearGradient id="frostedSheetLow" x1="80" y1="420" x2="520" y2="540" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#DDD6FE" stopOpacity="0.65" />
              <stop offset="45%" stopColor="#5A27A3" stopOpacity="0.40" />
              <stop offset="100%" stopColor="#200E3E" stopOpacity="0.52" />
            </linearGradient>

            <linearGradient id="frostedSheetMid" x1="80" y1="375" x2="520" y2="495" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#C4B5FD" stopOpacity="0.78" />
              <stop offset="48%" stopColor="#46207F" stopOpacity="0.48" />
              <stop offset="100%" stopColor="#200E3E" stopOpacity="0.60" />
            </linearGradient>

            <linearGradient id="frostedSheetTop" x1="80" y1="330" x2="520" y2="450" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#A78BFA" stopOpacity="0.85" />
              <stop offset="50%" stopColor="#5A27A3" stopOpacity="0.58" />
              <stop offset="100%" stopColor="#331860" stopOpacity="0.68" />
            </linearGradient>

            <linearGradient id="frostedEdge" x1="75" y1="320" x2="525" y2="480" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.82" />
              <stop offset="50%" stopColor="#C4B5FD" stopOpacity="0.50" />
              <stop offset="100%" stopColor="#8A57D4" stopOpacity="0.32" />
            </linearGradient>

            {/* Routing Folder Base Gradients */}
            <linearGradient id="folderTopSurface" x1="90" y1="260" x2="520" y2="390" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#F5F3FF" />
              <stop offset="55%" stopColor="#EDE9FE" />
              <stop offset="100%" stopColor="#DDD6FE" />
            </linearGradient>

            <linearGradient id="folderLeftBezel" x1="75" y1="310" x2="275" y2="440" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#C4B5FD" />
              <stop offset="100%" stopColor="#6D33BF" />
            </linearGradient>

            <linearGradient id="folderRightBezel" x1="275" y1="435" x2="530" y2="290" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#46207F" stopOpacity="0.88" />
              <stop offset="100%" stopColor="#8A57D4" stopOpacity="0.92" />
            </linearGradient>

            <linearGradient id="folderInnerWell" x1="120" y1="270" x2="460" y2="360" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#331860" stopOpacity="0.88" />
              <stop offset="55%" stopColor="#5A27A3" stopOpacity="0.76" />
              <stop offset="100%" stopColor="#A882E2" stopOpacity="0.88" />
            </linearGradient>

            {/* Colored Middle Accent Sheets (Lavender-Orchid & Warm Amber) */}
            <linearGradient id="orchidSheet" x1="160" y1="230" x2="520" y2="310" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#E9D5FF" />
              <stop offset="45%" stopColor="#A882E2" />
              <stop offset="100%" stopColor="#6D33BF" />
            </linearGradient>

            <linearGradient id="amberSheet" x1="150" y1="200" x2="515" y2="275" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FDE68A" />
              <stop offset="50%" stopColor="#FBBF24" />
              <stop offset="100%" stopColor="#D97706" />
            </linearGradient>

            {/* Top Primary Isometric Document Sheet */}
            <linearGradient id="mainDocSurface" x1="75" y1="160" x2="520" y2="350" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FFFFFF" />
              <stop offset="60%" stopColor="#FAF5FF" />
              <stop offset="100%" stopColor="#EDE9FE" />
            </linearGradient>

            <linearGradient id="mainDocShine" x1="180" y1="140" x2="360" y2="340" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.95" />
              <stop offset="45%" stopColor="#FFFFFF" stopOpacity="0.55" />
              <stop offset="50%" stopColor="#F3E8FF" stopOpacity="0.1" />
              <stop offset="100%" stopColor="#EDE9FE" stopOpacity="0" />
            </linearGradient>

            <linearGradient id="mainDocEdgeLeft" x1="70" y1="275" x2="280" y2="375" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#DDD6FE" />
              <stop offset="100%" stopColor="#A78BFA" />
            </linearGradient>

            <linearGradient id="mainDocEdgeRight" x1="280" y1="375" x2="535" y2="215" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#A78BFA" />
              <stop offset="100%" stopColor="#DDD6FE" />
            </linearGradient>

            {/* Official Seal / Stamp Gradient */}
            <linearGradient id="goldSeal" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#FBBF24" />
              <stop offset="100%" stopColor="#D97706" />
            </linearGradient>

            <linearGradient id="purpleBadge" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#5A27A3" />
              <stop offset="100%" stopColor="#331860" />
            </linearGradient>
          </defs>

          {/* ==============================================================
              1. FOUR TRANSLUCENT FROSTED-GLASS SHEETS (Independent Slinky Stack)
             ============================================================== */}
          {/* Frosted Sheet 4 (Deepest wireframe glass plane) */}
          <g className="animate-slinky-sheet slinky-sheet-4">
            <polygon
              points="82,486 322,348 512,458 272,596"
              fill="url(#frostedSheetDeep)"
              stroke="url(#frostedEdge)"
              strokeWidth="1"
            />
          </g>

          {/* Frosted Sheet 3 (Lower glass plane) */}
          <g className="animate-slinky-sheet slinky-sheet-3">
            <polygon
              points="82,442 322,304 512,414 272,552"
              fill="url(#frostedSheetLow)"
              stroke="url(#frostedEdge)"
              strokeWidth="1.2"
            />
          </g>

          {/* Frosted Sheet 2 (Middle glass plane - with subtle routing flow path) */}
          <g className="animate-slinky-sheet slinky-sheet-2">
            <polygon
              points="82,398 322,260 512,370 272,508"
              fill="url(#frostedSheetMid)"
              stroke="url(#frostedEdge)"
              strokeWidth="1.4"
            />
            {/* Isometric routing path lines on middle frosted glass */}
            <polyline
              points="156,396 248,343 318,383 412,329"
              stroke="#EDE9FE"
              strokeOpacity="0.6"
              strokeWidth="2"
              strokeDasharray="5 5"
              strokeLinecap="round"
            />
            <circle cx="156" cy="396" r="4" fill="#FDE68A" fillOpacity="0.9" />
            <circle cx="248" cy="343" r="4" fill="#DDD6FE" fillOpacity="0.9" />
            <circle cx="318" cy="383" r="4" fill="#FDE68A" fillOpacity="0.9" />
          </g>

          {/* Frosted Sheet 1 (Upper translucent glass) */}
          <g className="animate-slinky-sheet slinky-sheet-1">
            <polygon
              points="82,354 322,216 512,326 272,464"
              fill="url(#frostedSheetTop)"
              stroke="url(#frostedEdge)"
              strokeWidth="1.5"
            />
          </g>

          {/* ==============================================================
              2. ISOMETRIC 3D ROUTING PORTFOLIO / DOCUMENT TRAY BASE & TOP STACK
             ============================================================== */}
          <g className="animate-slinky-stack">
          {/* Extruded Left 3D Thickness Wall */}
          <path
            d="M 76 312 L 274 426 L 274 442 L 76 328 Z"
            fill="url(#folderLeftBezel)"
          />
          {/* Extruded Right 3D Thickness Wall */}
          <path
            d="M 274 426 L 528 280 L 528 296 L 274 442 Z"
            fill="url(#folderRightBezel)"
          />
          {/* Routing Tray Side Status Indicators (Isometric slots on left bezel) */}
          <polygon points="98,329 108,335 108,340 98,334" fill="#4C1D95" fillOpacity="0.75" />
          <polygon points="116,339 132,348 132,353 116,344" fill="#581C87" fillOpacity="0.75" />
          <polygon points="140,353 156,362 156,367 140,358" fill="#6D28D9" fillOpacity="0.75" />

          {/* Top Surface of the 3D Routing Folder Base */}
          <polygon
            points="76,312 330,166 528,280 274,426"
            fill="url(#folderTopSurface)"
            stroke="#EDE9FE"
            strokeWidth="1.5"
          />

          {/* Recessed Document Well & Routing Matrix inside the Base Tray */}
          <polygon
            points="106,308 326,182 478,270 258,396"
            fill="url(#folderInnerWell)"
          />
          {/* Isometric Routing Matrix Grid Cells (Representing Office Checkpoints) */}
          <g opacity="0.68">
            <polygon points="130,305 162,287 182,299 150,317" fill="#EDE9FE" />
            <polygon points="170,282 202,264 222,276 190,294" fill="#EDE9FE" />
            <polygon points="210,259 242,241 262,253 230,271" fill="#DDD6FE" />
            <polygon points="158,322 190,304 210,316 178,334" fill="#DDD6FE" />
            <polygon points="198,299 230,281 250,293 218,311" fill="#C4B5FD" />
            <polygon points="238,276 270,258 290,270 258,288" fill="#C4B5FD" />
          </g>
          {/* Highlighted Stamp Pad on the right side of the folder tray */}
          <polygon
            points="318,342 386,303 420,322 352,361"
            fill="#C4B5FD"
            fillOpacity="0.72"
          />

          {/* ==============================================================
              3. LAYERED COLORED ACCENT SHEETS (Orchid & Warm Amber)
             ============================================================== */}
          {/* Sheet A: Soft Orchid/Lavender Endorsement Sheet */}
          <g>
            <path d="M 272 396 L 520 258 L 520 264 L 272 402 Z" fill="#A855F7" />
            <polygon
              points="86,304 334,166 520,258 272,396"
              fill="url(#orchidSheet)"
            />
            <line x1="350" y1="242" x2="468" y2="300" stroke="#FFFFFF" strokeOpacity="0.55" strokeWidth="2.5" strokeLinecap="round" />
            <line x1="330" y1="255" x2="448" y2="313" stroke="#FFFFFF" strokeOpacity="0.45" strokeWidth="2.5" strokeLinecap="round" />
          </g>

          {/* Sheet B: Warm Amber/Gold Academic Clearance Sheet */}
          <g>
            <path d="M 276 380 L 516 236 L 516 242 L 276 386 Z" fill="#D97706" />
            <polygon
              points="84,296 332,152 516,236 276,380"
              fill="url(#amberSheet)"
            />
            {/* Index tab on the amber clearance sheet */}
            <polygon points="448,205 478,188 504,200 474,217" fill="#FBBF24" stroke="#FEF3C7" strokeWidth="1" />
            <line x1="345" y1="215" x2="462" y2="269" stroke="#FEF3C7" strokeOpacity="0.8" strokeWidth="2.5" strokeLinecap="round" />
            <line x1="322" y1="229" x2="438" y2="283" stroke="#FEF3C7" strokeOpacity="0.65" strokeWidth="2.5" strokeLinecap="round" />
          </g>

          {/* ==============================================================
              4. PRIMARY 3D ISOMETRIC ACADEMIC DOCUMENT SHEET (Top Layer)
             ============================================================== */}
          <g>
            {/* Soft shadow cast by top sheet onto colored sheets below */}
            <polygon
              points="82,292 338,144 522,226 278,374"
              fill="#3B0764"
              fillOpacity="0.16"
            />

            {/* 3D Paper Thickness — Front-Left Edge */}
            <path
              d="M 74 280 L 278 362 L 278 371 L 74 289 Z"
              fill="url(#mainDocEdgeLeft)"
            />
            {/* 3D Paper Thickness — Front-Right Edge */}
            <path
              d="M 278 362 L 534 206 L 534 215 L 278 371 Z"
              fill="url(#mainDocEdgeRight)"
            />

            {/* Main Crisp White/Lavender Isometric Document Surface */}
            <polygon
              points="74,280 330,124 534,206 278,362"
              fill="url(#mainDocSurface)"
              stroke="#FFFFFF"
              strokeWidth="2"
            />

            {/* Glossy Diagonal Specular Reflection (Matches Reference Image Sheen) */}
            <polygon
              points="74,280 330,124 415,158 212,335"
              fill="url(#mainDocShine)"
            />

            {/* ---- Isometric Document Content (Aligned to 30° Axes) ---- */}

            {/* 1. Institutional Header Emblem & Document Title Block */}
            <polygon
              points="296,166 332,144 364,157 328,179"
              fill="url(#purpleBadge)"
            />
            <polyline
              points="320,163 328,167 343,156"
              stroke="#FDE68A"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {/* Header Title & Control Number Bars */}
            <line x1="354" y1="168" x2="438" y2="202" stroke="#4C1D95" strokeWidth="6" strokeLinecap="round" />
            <line x1="338" y1="178" x2="402" y2="204" stroke="#A78BFA" strokeWidth="4" strokeLinecap="round" />
            {/* Control Number Pill on Top-Right of Document */}
            <polygon points="444,196 472,179 498,190 470,207" fill="#F3E8FF" stroke="#C4B5FD" strokeWidth="1" />

            {/* Subtle Divider Rule under Header */}
            <line x1="268" y1="186" x2="462" y2="264" stroke="#E9D5FF" strokeWidth="2" strokeLinecap="round" />

            {/* 2. Isometric Routing Checkboxes & Printed Document Lines */}
            {/* Row 1: Verified Requirement (Checkmark + Text Lines) */}
            <polygon points="240,202 258,191 274,198 256,209" fill="#EDE9FE" stroke="#8B5CF6" strokeWidth="1.5" />
            <polyline points="251,201 256,204 266,196" stroke="#6D28D9" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
            <line x1="282" y1="204" x2="412" y2="256" stroke="#6D28D9" strokeOpacity="0.45" strokeWidth="4.5" strokeLinecap="round" />
            <line x1="268" y1="212" x2="368" y2="252" stroke="#C4B5FD" strokeWidth="3.5" strokeLinecap="round" />

            {/* Row 2: Endorsed by Chairperson (Checkmark + Text Lines) */}
            <polygon points="196,229 214,218 230,225 212,236" fill="#EDE9FE" stroke="#8B5CF6" strokeWidth="1.5" />
            <polyline points="207,228 212,231 222,223" stroke="#6D28D9" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
            <line x1="238" y1="231" x2="366" y2="282" stroke="#6D28D9" strokeOpacity="0.45" strokeWidth="4.5" strokeLinecap="round" />
            <line x1="224" y1="239" x2="332" y2="282" stroke="#C4B5FD" strokeWidth="3.5" strokeLinecap="round" />

            {/* Row 3: College Dean Approval (Checkmark + Text Lines) */}
            <polygon points="152,256 170,245 186,252 168,263" fill="#FEF3C7" stroke="#F59E0B" strokeWidth="1.5" />
            <polyline points="163,255 168,258 178,250" stroke="#D97706" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
            <line x1="194" y1="258" x2="302" y2="301" stroke="#6D28D9" strokeOpacity="0.45" strokeWidth="4.5" strokeLinecap="round" />
            <line x1="180" y1="266" x2="264" y2="300" stroke="#C4B5FD" strokeWidth="3.5" strokeLinecap="round" />

            {/* 3. Isometric Signatory Block (Bottom-Left of Sheet) */}
            <path
              d="M 142 284 C 154 276, 162 288, 174 280 C 182 275, 190 286, 202 282"
              stroke="#6D28D9"
              strokeWidth="2"
              strokeLinecap="round"
              fill="none"
            />
            <line x1="132" y1="286" x2="212" y2="318" stroke="#A78BFA" strokeWidth="2" strokeLinecap="round" />
            <line x1="122" y1="293" x2="182" y2="317" stroke="#DDD6FE" strokeWidth="3" strokeLinecap="round" />

            {/* 4. Official Institutional Seal / Stamp Accent (Lower Corner) */}
            <g transform="translate(310, 304) rotate(-28) scale(1, 0.62)">
              <polygon points="-10,22 -18,44 -8,38 -2,46 4,24" fill="#7C3AED" />
              <polygon points="6,22 14,44 20,36 28,42 18,20" fill="#6D28D9" />
              <circle cx="4" cy="4" r="24" fill="url(#goldSeal)" stroke="#FEF3C7" strokeWidth="2" />
              <circle cx="4" cy="4" r="16" fill="#581C87" stroke="#FDE68A" strokeWidth="1.5" strokeDasharray="3 2" />
              <polyline points="-3,4 2,9 12,-2" stroke="#FEF3C7" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
            </g>
          </g>

          {/* ==============================================================
              5. FLOATING MINI ROUTING STATUS CARD (Top-Left Hover Accent)
             ============================================================== */}
          <g>
            <polygon points="136,192 222,140 278,164 192,216" fill="#4C1D95" fillOpacity="0.12" />
            <path d="M 126 174 L 182 198 L 182 203 L 126 179 Z" fill="#DDD6FE" />
            <path d="M 182 198 L 268 146 L 268 151 L 182 203 Z" fill="#C4B5FD" />
            <polygon
              points="126,174 212,122 268,146 182,198"
              fill="#FFFFFF"
              fillOpacity="0.94"
              stroke="#EDE9FE"
              strokeWidth="1.5"
            />
            <polygon points="196,138 210,130 222,135 208,143" fill="#7C3AED" />
            <line x1="162" y1="164" x2="202" y2="140" stroke="#6D28D9" strokeWidth="4" strokeLinecap="round" />
            <line x1="174" y1="170" x2="226" y2="139" stroke="#C4B5FD" strokeWidth="3" strokeLinecap="round" />
            <line x1="186" y1="176" x2="232" y2="149" stroke="#E9D5FF" strokeWidth="3" strokeLinecap="round" />
          </g>
          </g>
        </svg>
      </div>
    </div>
  )
}

function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="relative grid min-h-dvh w-full overflow-hidden bg-[#F4F0FA] lg:grid-cols-[1.08fr_1.07fr]">
      {/* Top-Left: Back to Landing Page Button */}
      <div className=" z-20 px-4 pt-5 sm:px-8 sm:pt-7 lg:absolute lg:left-8 lg:top-7 lg:p-0">
        <Link
          to="/"
          className="inline-flex items-center gap-2 rounded-full bg-white/90 px-4 py-2 text-xs font-bold text-[#331860] shadow-xs ring-1 ring-purple-200/90 backdrop-blur transition-all hover:-translate-y-px hover:bg-white hover:text-[#200E3E] hover:shadow-card hover:ring-purple-300"
        >
          <ArrowLeft className="size-3.5" aria-hidden="true" />
          <span>Back to Landing Page</span>
        </Link>
      </div>

      {/* Left Side: Enclosed Rectangle Card shifted toward the right with generous side padding */}
      <div className="relative z-10 flex min-h-dvh items-center justify-center px-4 py-8 sm:px-8 lg:justify-end lg:pl-10 lg:pr-4 xl:pr-10">
        <div className="flex w-full max-w-[540px] flex-col justify-between rounded-3xl bg-white px-8 py-9 shadow-[0_24px_60px_-12px_rgba(46,16,101,0.22)] ring-1 ring-purple-300/75 sm:px-14 sm:py-11">
          {/* Top-Left: CESS DocuFlow Brand Mark / Emblem */}
          <div>
            <Link
              to="/"
              className="inline-flex items-center rounded-xl transition-opacity hover:opacity-90"
              aria-label="CESS DocuFlow home"
            >
              <Logo />
            </Link>
          </div>

          {/* Center Form Content */}
          <div className="my-7 w-full">{children}</div>

          {/* Academic Institutional Footer */}
          <p className="border-t border-purple-200/70 pt-5 text-center text-xs font-medium text-[#6B7280]">
            College of Education and Social Sciences · MSU at Naawan
          </p>
        </div>
      </div>

      {/* Right Side (~50% width): Full-Height Organic Purple Wave & 3D Floating Documents */}
      <IsometricDocumentsPanel />
    </main>
  )
}

type RegistrationFeedback = {
  type: 'success' | 'pending' | 'error'
  title: string
  message: string
}

type SignInLocationState = {
  from?: string | { pathname?: string; search?: string; hash?: string }
  signedOut?: boolean
  registrationNotice?: RegistrationFeedback
}

function RegistrationFeedbackBanner({
  feedback,
  onDismiss,
}: {
  feedback: RegistrationFeedback
  onDismiss: () => void
}) {
  const styles = {
    pending: {
      container: 'bg-warning-50 ring-warning-200',
      icon: 'text-warning-600',
      title: 'text-warning-900',
      body: 'text-warning-800',
      close: 'text-warning-700/75 hover:bg-warning-100 hover:text-warning-900',
      Icon: Clock,
    },
    success: {
      container: 'bg-success-50 ring-success-200',
      icon: 'text-success-600',
      title: 'text-success-900',
      body: 'text-success-800',
      close: 'text-success-700/75 hover:bg-success-100 hover:text-success-900',
      Icon: CheckCircle2,
    },
    error: {
      container: 'bg-danger-50 ring-danger-200',
      icon: 'text-danger-600',
      title: 'text-danger-900',
      body: 'text-danger-800',
      close: 'text-danger-700/75 hover:bg-danger-100 hover:text-danger-900',
      Icon: AlertCircle,
    },
  }[feedback.type]

  const Icon = styles.Icon

  return (
    <div
      role={feedback.type === 'error' ? 'alert' : 'status'}
      aria-live={feedback.type === 'error' ? 'assertive' : 'polite'}
      className={cn(
        'mt-5 flex items-start gap-3 rounded-xl p-3.5 sm:p-4 ring-1 ring-inset animate-fade-in',
        styles.container,
      )}
    >
      <Icon className={cn('mt-0.5 size-5 shrink-0', styles.icon)} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className={cn('text-sm font-bold leading-snug', styles.title)}>{feedback.title}</p>
        <p className={cn('mt-1 text-xs leading-relaxed', styles.body)}>{feedback.message}</p>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss notification"
        className={cn(
          '-mr-1 -mt-1 grid size-7 shrink-0 place-items-center rounded-lg transition-colors cursor-pointer',
          styles.close,
        )}
      >
        <X className="size-4" aria-hidden="true" />
      </button>
    </div>
  )
}

type PasswordCredentialLike = Credential & {
  id?: string
  password?: string
}

type PasswordCredentialCtor = new (data: {
  id: string
  password: string
  name?: string
}) => Credential

async function saveBrowserPasswordCredential(email: string, password: string, name?: string) {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return
  const Ctor = (window as unknown as { PasswordCredential?: PasswordCredentialCtor }).PasswordCredential
  if (!Ctor || !navigator.credentials?.store) return
  try {
    const credential = new Ctor({ id: email, password, name })
    await navigator.credentials.store(credential)
  } catch {
    // Browser declined or Credential Management API unavailable
  }
}

function isStandardRegistrationDepartment(value: string): boolean {
  return (REGISTRATION_DEPARTMENT_OPTIONS as readonly string[]).includes(value)
}

export function SignInPage() {
  const { user, signIn, signOut } = useSession()
  const toast = useToast()
  const navigate = useNavigate()
  const location = useLocation()
  const state = (location.state ?? {}) as SignInLocationState

  const emailId = useId()
  const passwordId = useId()
  const rememberId = useId()

  const [email, setEmail] = useState(() => readRememberedEmail())
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [rememberMe, setRememberMe] = useState(() => readRememberMePref())
  const [errors, setErrors] = useState<{ email?: string; password?: string; form?: string }>({})
  const [busy, setBusy] = useState(false)
  const userEditedCredentialsRef = useRef(false)
  const passwordAutoFilledRef = useRef(false)

  // Registration Mode State
  const [authMode, setAuthMode] = useState<'signin' | 'register'>('signin')
  const [regName, setRegName] = useState('')
  const [regEmail, setRegEmail] = useState('')
  const [regPassword, setRegPassword] = useState('')
  const [regConfirmPassword, setRegConfirmPassword] = useState('')
  const [showRegPassword, setShowRegPassword] = useState(false)
  const [showRegConfirmPassword, setShowRegConfirmPassword] = useState(false)
  const regIdNumberId = useId()
  const regPasswordId = useId()
  const regConfirmPasswordId = useId()
  const [regIdNumber, setRegIdNumber] = useState('')
  const [regRole, setRegRole] = useState<Role>('student')
  const [regOrigin, setRegOrigin] = useState<Origin | ''>('')
  const [regDept, setRegDept] = useState('')
  const [savedManualOrigin, setSavedManualOrigin] = useState<Origin | ''>('')
  const [savedManualDept, setSavedManualDept] = useState('')
  const [regErrors, setRegErrors] = useState<{
    name?: string
    email?: string
    idNumber?: string
    origin?: string
    dept?: string
    password?: string
    confirmPassword?: string
  }>({})
  const isIdsPrincipal = regRole === 'ids_principal'
  const [roleFocused, setRoleFocused] = useState(false)
  const [originFocused, setOriginFocused] = useState(false)
  const [deptFocused, setDeptFocused] = useState(false)
  const [regBusy, setRegBusy] = useState(false)
  const regFeedbackRef = useRef<HTMLDivElement>(null)
  const [regFeedback, setRegFeedback] = useState<RegistrationFeedback | null>(() => state.registrationNotice ?? null)

  // After signing in, submit() navigates directly to homeFor(u.role).
  // Avoid redirecting to a stale state.from path that may belong to a different role.

  // When Remember me is enabled, restore the encrypted remembered credential (AES-GCM via
  // non-extractable IndexedDB key) immediately after logout, falling back to the browser's
  // Credential Management API if available.
  useEffect(() => {
    if (user || authMode !== 'signin' || !rememberMe) return
    let cancelled = false
    const loadSavedCredential = async () => {
      try {
        const localCred = await loadRememberedCredential()
        if (cancelled || userEditedCredentialsRef.current) return
        if (localCred) {
          setEmail(localCred.email)
          setPassword(localCred.password)
          passwordAutoFilledRef.current = true
          return
        }
      } catch {
        // Continue to browser Credential Manager fallback
      }

      if (typeof navigator === 'undefined' || !navigator.credentials?.get) return
      try {
        const cred = (await navigator.credentials.get({
          password: true,
          mediation: 'optional',
        } as CredentialRequestOptions)) as PasswordCredentialLike | null
        if (cancelled || !cred || userEditedCredentialsRef.current) return
        if (cred.id && /^[^@\s]+@msunaawan\.edu\.ph$/i.test(cred.id.trim())) {
          setEmail(cred.id.trim().toLowerCase())
        }
        if (typeof cred.password === 'string' && cred.password.length > 0) {
          setPassword(cred.password)
          passwordAutoFilledRef.current = true
        }
      } catch {
        // Browser does not support PasswordCredential or user dismissed picker
      }
    }
    void loadSavedCredential()
    return () => {
      cancelled = true
    }
  }, [user, authMode, rememberMe])

  const dismissRegFeedback = () => {
    setRegFeedback(null)
    if (state.registrationNotice) {
      navigate('/sign-in', { replace: true, state: state.from ? { from: state.from } : {} })
    }
  }

  const resetRegisterForm = () => {
    setRegName('')
    setRegEmail('')
    setRegIdNumber('')
    setRegRole('student')
    setRegOrigin('')
    setRegDept('')
    setSavedManualOrigin('')
    setSavedManualDept('')
    setRegPassword('')
    setRegConfirmPassword('')
    setShowRegPassword(false)
    setShowRegConfirmPassword(false)
    setRegErrors({})
  }

  const handleRegRoleChange = (nextRole: Role) => {
    const prevRole = regRole
    setRegRole(nextRole)
    if (nextRole === 'ids_principal') {
      if (prevRole !== 'ids_principal') {
        setSavedManualOrigin(regOrigin)
        setSavedManualDept(isStandardRegistrationDepartment(regDept) ? regDept : '')
      }
      setRegOrigin(IDS_PRINCIPAL_ORIGIN)
      setRegDept(IDS_PRINCIPAL_DEPARTMENT)
      setOriginFocused(false)
      setDeptFocused(false)
      setRegErrors((prev) => ({ ...prev, origin: undefined, dept: undefined }))
      return
    }
    if (prevRole === 'ids_principal') {
      setRegOrigin(savedManualOrigin)
      setRegDept(isStandardRegistrationDepartment(savedManualDept) ? savedManualDept : '')
      setRegErrors((prev) => ({ ...prev, origin: undefined, dept: undefined }))
    }
  }

  const handleEmailChange = (nextEmail: string) => {
    userEditedCredentialsRef.current = true
    setEmail(nextEmail)
    if (passwordAutoFilledRef.current && nextEmail.trim().toLowerCase() !== readRememberedEmail()) {
      setPassword('')
      passwordAutoFilledRef.current = false
    }
    if (errors.email) setErrors((prev) => ({ ...prev, email: undefined }))
  }

  const handlePasswordChange = (nextPassword: string) => {
    userEditedCredentialsRef.current = true
    passwordAutoFilledRef.current = false
    setPassword(nextPassword)
    if (errors.password) setErrors((prev) => ({ ...prev, password: undefined }))
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const next: typeof errors = {}
    const cleanEmail = email.trim().toLowerCase()
    if (!cleanEmail) {
      next.email = 'Please enter your university Gmail address.'
    } else if (!/^[^@\s]+@msunaawan\.edu\.ph$/i.test(cleanEmail)) {
      next.email = 'Only official university Gmail accounts (@msunaawan.edu.ph) are accepted.'
    }
    if (!password) {
      next.password = 'Please enter your password.'
    }
    setErrors(next)
    if (Object.keys(next).length) return
    setBusy(true)
    try {
      const u = await api.signIn(cleanEmail, password, rememberMe)
      if (rememberMe) {
        await saveRememberedCredential(cleanEmail, password)
        void saveBrowserPasswordCredential(cleanEmail, password, u.name)
      } else {
        await clearRememberedCredential(false)
        if (typeof navigator !== 'undefined' && navigator.credentials?.preventSilentAccess) {
          void navigator.credentials.preventSilentAccess().catch(() => undefined)
        }
      }
      signIn(u, rememberMe)
      const fromTarget =
        typeof state.from === 'string'
          ? state.from
          : state.from?.pathname
            ? `${state.from.pathname}${state.from.search ?? ''}${state.from.hash ?? ''}`
            : null
      const destination =
        fromTarget && fromTarget.startsWith('/app/documents/')
          ? fromTarget
          : homeFor(u.role)
      navigate(destination, { replace: true })
    } catch (err) {
      setErrors({ form: friendlyError(err) })
    } finally {
      setBusy(false)
    }
  }

  const submitRegister = async (e: FormEvent) => {
    e.preventDefault()
    setRegFeedback(null)
    const errs: typeof regErrors = {}
    if (!regName.trim()) errs.name = 'Please enter your full name.'
    if (!regEmail.trim()) errs.email = 'Please enter your institutional email.'
    else if (!/^[^@\s]+@msunaawan\.edu\.ph$/i.test(regEmail.trim())) {
      errs.email = 'Email must be an official @msunaawan.edu.ph address.'
    }
    const cleanIdNumber = regIdNumber.trim()
    if (!cleanIdNumber) errs.idNumber = 'Please enter your Student / Employee ID number.'
    else if (!/^\d{1,10}$/.test(cleanIdNumber)) {
      errs.idNumber = 'ID number must be numeric and up to 10 digits (e.g. 1270635).'
    }
    if (regPassword.length < 8) errs.password = 'Choose a password of at least 8 characters.'
    else if (!/[A-Z]/.test(regPassword) || !/[a-z]/.test(regPassword) || !/\d/.test(regPassword)) {
      errs.password = 'Password must include at least 1 uppercase letter, 1 lowercase letter, and 1 number.'
    }
    if (!regConfirmPassword) errs.confirmPassword = 'Please confirm your password.'
    else if (regConfirmPassword !== regPassword) errs.confirmPassword = 'Passwords do not match.'
    const effectiveOrigin = isIdsPrincipal ? IDS_PRINCIPAL_ORIGIN : regOrigin
    const effectiveDept = isIdsPrincipal ? IDS_PRINCIPAL_DEPARTMENT : regDept.trim()
    if (!effectiveOrigin) errs.origin = 'Please select your Unit / School.'
    if (!effectiveDept) errs.dept = 'Please select your Department / Degree Program.'
    setRegErrors(errs)
    if (Object.keys(errs).length) {
      return
    }

    setRegBusy(true)
    try {
      const cleanEmail = regEmail.trim().toLowerCase()
      const result = await api.registerUser({
        name: regName.trim(),
        email: cleanEmail,
        password: regPassword,
        confirmPassword: regConfirmPassword,
        idNumber: cleanIdNumber,
        requestedRole: regRole,
        department: effectiveDept,
        origin: effectiveOrigin as Origin,
      })

      const isVerified = Boolean(
        result.verified ||
        result.status === 'approved' ||
        result.status === 'verified' ||
        result.status === 'activated',
      )

      const notice: RegistrationFeedback = isVerified
        ? {
          type: 'success',
          title: 'Account Created & Verified',
          message: result.message || 'Your account is verified. You can now sign in with your credentials.',
        }
        : {
          type: 'pending',
          title: 'Account Created - Pending Verification',
          message:
            'Your registration has been submitted to the College Secretary. Account verification is required before you can log in.',
        }

      resetRegisterForm()
      setErrors({})
      setPassword('')
      if (isVerified) {
        setEmail(cleanEmail)
      }
      setRegFeedback(notice)
      setAuthMode('signin')
      navigate('/sign-in', {
        replace: true,
        state: {
          ...(state.from ? { from: state.from } : {}),
          registrationNotice: notice,
        },
      })

      if (isVerified) {
        toast.success(notice.title, 'You can now sign in with your institutional email and password.')
      } else {
        toast.warning(notice.title, 'Verification by the College Secretary is required before logging in.')
      }

      requestAnimationFrame(() => regFeedbackRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }))
    } catch (err) {
      const rawMessage = friendlyError(err)
      const leaksAccountExistence =
        /already\s+(exists|registered|pending)|account\s+.*already|use\s+forgot\s+password|pending\s+verification/i.test(
          rawMessage,
        )
      setRegFeedback({
        type: 'error',
        title: 'Unable to Complete Registration',
        message: leaksAccountExistence
          ? 'We couldn’t complete registration with these details. Please double-check your information, or try signing in or using Forgot Password if you already have an account.'
          : rawMessage,
      })
      requestAnimationFrame(() => regFeedbackRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }))
    } finally {
      setRegBusy(false)
    }
  }

  return (
    <AuthLayout>
      <div className="w-full animate-fade-up">
        {authMode === 'signin' ? (
          <>
            <h1 className="font-display text-2xl font-bold tracking-tight text-[#1E1035] sm:text-[30px] sm:leading-tight">
              Welcome to CESS DocuFlow
            </h1>
            <p className="mt-1.5 text-sm font-medium text-[#6B7280]">
              Your documents, one clear path.
            </p>

            {user && (
              <Callout tone="brand" className="mt-5" title={`Currently signed in as ${user.name}`}>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span>Role: <strong className="capitalize">{user.role}</strong> ({user.department ?? user.origin})</span>
                  <div className="flex items-center gap-3">
                    <Link to={homeFor(user.role)} className="font-semibold underline hover:text-brand-900">
                      Go to Dashboard &rarr;
                    </Link>
                    <button
                      type="button"
                      onClick={() => signOut()}
                      className="font-semibold text-rose-700 underline hover:text-rose-900 cursor-pointer"
                    >
                      Sign Out
                    </button>
                  </div>
                </div>
              </Callout>
            )}

            {regFeedback && !errors.form && (
              <div ref={regFeedbackRef}>
                <RegistrationFeedbackBanner feedback={regFeedback} onDismiss={dismissRegFeedback} />
              </div>
            )}

            {state.signedOut && !errors.form && !regFeedback && (
              <Callout tone="success" icon={ShieldCheck} className="mt-5">
                You’ve been signed out securely. Your session has ended.
              </Callout>
            )}
            {errors.form && (
              <Callout tone="danger" className="mt-5" title="We couldn’t sign you in">
                {errors.form.replace(/^We couldn’t sign you in\. /, '')}
              </Callout>
            )}

            <form onSubmit={submit} method="post" autoComplete="on" noValidate className="mt-6 sm:mt-7 space-y-4">
              {/* Field 1: University Gmail Account */}
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label htmlFor={emailId} className="block text-xs font-semibold text-[#1E1035]">
                    University Gmail Account
                  </label>
                  <span className="text-[11px] font-medium text-purple-700">@msunaawan.edu.ph only</span>
                </div>
                <div className="relative">
                  <Mail
                    className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-purple-800/80"
                    aria-hidden="true"
                  />
                  <input
                    id={emailId}
                    name="username"
                    type="email"
                    autoComplete="username"
                    value={email}
                    onChange={(e) => handleEmailChange(e.target.value)}
                    placeholder="username@msunaawan.edu.ph"
                    aria-invalid={!!errors.email}
                    aria-describedby={errors.email ? `${emailId}-error` : undefined}
                    className={cn(
                      'h-11 w-full rounded-full bg-[#F1ECF9] pl-11 pr-4 text-sm text-[#1E1035] ring-1 ring-inset ring-purple-300/85 transition-all',
                      'placeholder:text-[#6B7280]/75 hover:ring-purple-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-purple-700',
                      errors.email && 'bg-danger-50/50 ring-danger-500 focus:ring-danger-500',
                    )}
                  />
                </div>
                {errors.email && (
                  <p id={`${emailId}-error`} role="alert" className="mt-1.5 flex items-center gap-1.5 pl-3 text-xs font-medium text-danger-700">
                    <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                    {errors.email}
                  </p>
                )}
              </div>

              {/* Field 2: Password */}
              <div>
                <label htmlFor={passwordId} className="mb-1.5 block text-xs font-semibold text-[#1E1035]">
                  Password
                </label>
                <div className="relative">
                  <Lock
                    className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-purple-800/80"
                    aria-hidden="true"
                  />
                  <input
                    id={passwordId}
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => handlePasswordChange(e.target.value)}
                    placeholder="Enter your password"
                    aria-invalid={!!errors.password}
                    aria-describedby={errors.password ? `${passwordId}-error` : undefined}
                    className={cn(
                      'h-11 w-full rounded-full bg-[#F1ECF9] pl-11 pr-11 text-sm text-[#1E1035] ring-1 ring-inset ring-purple-300/85 transition-all',
                      'placeholder:text-[#6B7280]/75 hover:ring-purple-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-purple-700',
                      errors.password && 'bg-danger-50/50 ring-danger-500 focus:ring-danger-500',
                    )}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    aria-pressed={showPassword}
                    className="absolute right-3 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-full text-[#6B7280] transition-colors hover:bg-purple-200/60 hover:text-purple-900"
                  >
                    {showPassword ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
                  </button>
                </div>
                {errors.password && (
                  <p id={`${passwordId}-error`} role="alert" className="mt-1.5 flex items-center gap-1.5 pl-3 text-xs font-medium text-danger-700">
                    <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                    {errors.password}
                  </p>
                )}
              </div>

              {/* Controls & Links: Remember me + Forgot Password? */}
              <div className="flex items-center justify-between pt-0.5 text-xs">
                <label htmlFor={rememberId} className="inline-flex cursor-pointer items-center gap-2 text-[#6B7280] select-none hover:text-[#1E1035]">
                  <input
                    id={rememberId}
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => {
                      const checked = e.target.checked
                      setRememberMe(checked)
                      if (!checked) {
                        void clearRememberedCredential(false)
                        if (passwordAutoFilledRef.current) {
                          setPassword('')
                          passwordAutoFilledRef.current = false
                        }
                      }
                    }}
                    className="size-3.5 cursor-pointer rounded border-purple-400 accent-purple-800"
                  />
                  <span className="font-medium">Remember me</span>
                </label>
                <Link
                  to="/forgot-password"
                  className="font-semibold text-purple-800 transition-colors hover:text-purple-950 hover:underline"
                >
                  Forgot Password?
                </Link>
              </div>

              {/* Primary Sign In Button */}
              <div className="pt-2">
                <button
                  type="submit"
                  disabled={busy}
                  aria-busy={busy}
                  className={cn(
                    'inline-flex h-11 w-full items-center justify-center gap-2 rounded-full px-8 text-sm font-bold text-white transition-all duration-200',
                    'bg-gradient-to-r from-[#5B3A99] via-[#4B2E81] to-[#3D246B] shadow-[0_8px_22px_-6px_rgba(91,58,153,0.60)]',
                    'hover:-translate-y-0.5 hover:from-[#4B2E81] hover:to-[#2A174C] hover:shadow-[0_12px_28px_-6px_rgba(42,23,76,0.75)]',
                    'active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer',
                  )}
                >
                  <span>{busy ? 'Signing in…' : 'Sign In'}</span>
                  {!busy && <ArrowRight className="size-4" aria-hidden="true" />}
                </button>
              </div>

              {/* Toggle to Registration Mode */}
              <div className="mt-5 text-center text-xs text-[#6B7280]">
                First time using CESS DocuFlow?{' '}
                <button
                  type="button"
                  onClick={() => {
                    dismissRegFeedback()
                    setErrors({})
                    setRegErrors({})
                    setAuthMode('register')
                  }}
                  className="font-bold text-purple-800 hover:text-purple-950 hover:underline cursor-pointer"
                >
                  Register with Institutional Email
                </button>
              </div>
            </form>
          </>
        ) : (
          /* REGISTRATION MODE */
          <>
            <h1 className="font-display text-2xl font-bold tracking-tight text-[#1E1035] sm:text-[30px] sm:leading-tight">
              Create Account
            </h1>
            <p className="mt-1.5 text-sm font-medium text-[#6B7280]">
              Register with your @msunaawan.edu.ph institutional email.
            </p>

            {regFeedback && (
              <div ref={regFeedbackRef}>
                <RegistrationFeedbackBanner feedback={regFeedback} onDismiss={dismissRegFeedback} />
              </div>
            )}

            <form onSubmit={submitRegister} noValidate className="mt-6 space-y-3.5">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#1E1035]">Full Name</label>
                <input
                  type="text"
                  value={regName}
                  onChange={(e) => {
                    setRegName(e.target.value)
                    if (regErrors.name) setRegErrors((prev) => ({ ...prev, name: undefined }))
                  }}
                  placeholder="e.g. Maria Clara Santos"
                  required
                  aria-invalid={!!regErrors.name}
                  className={cn(
                    'h-10 w-full rounded-full bg-[#F1ECF9] px-4 text-sm text-[#1E1035] ring-1 ring-inset ring-purple-300/85 focus:bg-white focus:outline-none focus:ring-2 focus:ring-purple-700 transition-all',
                    regErrors.name && 'bg-danger-50/50 ring-danger-500 focus:ring-danger-500',
                  )}
                />
                {regErrors.name && (
                  <p role="alert" className="mt-1 flex items-center gap-1.5 pl-3 text-xs font-medium text-danger-700">
                    <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                    {regErrors.name}
                  </p>
                )}
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="block text-xs font-semibold text-[#1E1035]">
                    Institutional Email
                  </label>
                  <span className="text-[11px] font-medium text-purple-700">@msunaawan.edu.ph only</span>
                </div>
                <input
                  type="email"
                  value={regEmail}
                  onChange={(e) => {
                    setRegEmail(e.target.value)
                    if (regErrors.email) setRegErrors((prev) => ({ ...prev, email: undefined }))
                  }}
                  placeholder="username@msunaawan.edu.ph"
                  required
                  aria-invalid={!!regErrors.email}
                  className={cn(
                    'h-10 w-full rounded-full bg-[#F1ECF9] px-4 text-sm text-[#1E1035] ring-1 ring-inset ring-purple-300/85 focus:bg-white focus:outline-none focus:ring-2 focus:ring-purple-700 transition-all',
                    regErrors.email && 'bg-danger-50/50 ring-danger-500 focus:ring-danger-500',
                  )}
                />
                {regErrors.email && (
                  <p role="alert" className="mt-1 flex items-center gap-1.5 pl-3 text-xs font-medium text-danger-700">
                    <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                    {regErrors.email}
                  </p>
                )}
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label htmlFor={regIdNumberId} className="block text-xs font-semibold text-[#1E1035]">
                    Student / Employee ID Number
                  </label>
                  <span className="text-[11px] font-medium text-purple-700">Up to 10 digits</span>
                </div>
                <input
                  id={regIdNumberId}
                  type="text"
                  inputMode="numeric"
                  maxLength={10}
                  pattern="\d{1,10}"
                  required
                  value={regIdNumber}
                  onChange={(e) => {
                    const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 10)
                    setRegIdNumber(digitsOnly)
                    if (regErrors.idNumber) setRegErrors((prev) => ({ ...prev, idNumber: undefined }))
                  }}
                  placeholder="e.g. 1270635"
                  aria-invalid={!!regErrors.idNumber}
                  aria-describedby={regErrors.idNumber ? `${regIdNumberId}-error` : undefined}
                  className={cn(
                    'h-10 w-full rounded-full bg-[#F1ECF9] px-4 text-sm text-[#1E1035] ring-1 ring-inset ring-purple-300/85 focus:bg-white focus:outline-none focus:ring-2 focus:ring-purple-700 transition-all',
                    regErrors.idNumber && 'bg-danger-50/50 ring-danger-500 focus:ring-danger-500',
                  )}
                />
                {regErrors.idNumber && (
                  <p id={`${regIdNumberId}-error`} role="alert" className="mt-1 flex items-center gap-1.5 pl-3 text-xs font-medium text-danger-700">
                    <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                    {regErrors.idNumber}
                  </p>
                )}
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#1E1035]">Role</label>
                  <div className="group relative">
                    <select
                      aria-label="Role"
                      value={regRole}
                      onChange={(e) => {
                        setRoleFocused(false)
                        e.currentTarget.blur()
                        handleRegRoleChange(e.target.value as Role)
                      }}
                      onFocus={() => setRoleFocused(true)}
                      onBlur={() => setRoleFocused(false)}
                      className="h-10 w-full appearance-none rounded-full bg-[#F1ECF9] pl-3.5 pr-8 text-xs text-[#1E1035] ring-1 ring-inset ring-purple-300/85 focus:bg-white focus:outline-none focus:ring-2 focus:ring-purple-700 cursor-pointer"
                    >
                      {REGISTRATION_ROLES.map((item) => (
                        <option key={item.value} value={item.value}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                    <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center pr-3">
                      <ChevronDown
                        className={cn(
                          'size-3.5 text-purple-700 transform-gpu transition-all duration-300 [transition-timing-function:cubic-bezier(0.16,1,0.3,1)]',
                          !roleFocused && 'group-hover:translate-y-0.5',
                        )}
                        style={{
                          transform: roleFocused ? 'rotate(180deg)' : 'rotate(0deg)',
                          transformOrigin: 'center',
                        }}
                        aria-hidden="true"
                      />
                    </div>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#1E1035]">Unit / School</label>
                  <div className="group relative">
                    <select
                      aria-label="Unit / School"
                      value={regOrigin}
                      disabled={isIdsPrincipal}
                      aria-readonly={isIdsPrincipal}
                      aria-invalid={!!regErrors.origin}
                      onChange={(e) => {
                        setOriginFocused(false)
                        e.currentTarget.blur()
                        const nextOrigin = e.target.value as Origin | ''
                        setRegOrigin(nextOrigin)
                        setSavedManualOrigin(nextOrigin)
                        if (regErrors.origin) setRegErrors((prev) => ({ ...prev, origin: undefined }))
                      }}
                      onFocus={() => setOriginFocused(true)}
                      onBlur={() => setOriginFocused(false)}
                      className={cn(
                        'h-10 w-full appearance-none rounded-full bg-[#F1ECF9] pl-3.5 pr-8 text-xs text-[#1E1035] ring-1 ring-inset ring-purple-300/85 focus:bg-white focus:outline-none focus:ring-2 focus:ring-purple-700 transition-all',
                        isIdsPrincipal
                          ? 'cursor-not-allowed bg-[#EAE3F6] text-[#3B2660] ring-purple-300/70 opacity-90'
                          : 'cursor-pointer',
                        !regOrigin && !isIdsPrincipal && 'text-[#6B7280]',
                        regErrors.origin && 'bg-danger-50/50 ring-danger-500 focus:ring-danger-500',
                      )}
                    >
                      {!isIdsPrincipal && <option value="">Select Unit / School</option>}
                      <option value="CESS">{UNIT_SCHOOL_LABEL.CESS}</option>
                      <option value="IDS">{UNIT_SCHOOL_LABEL.IDS}</option>
                    </select>
                    <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center pr-3">
                      <ChevronDown
                        className={cn(
                          'size-3.5 text-purple-700 transform-gpu transition-all duration-300 [transition-timing-function:cubic-bezier(0.16,1,0.3,1)]',
                          isIdsPrincipal ? 'opacity-45' : !originFocused && 'group-hover:translate-y-0.5',
                        )}
                        style={{
                          transform: originFocused && !isIdsPrincipal ? 'rotate(180deg)' : 'rotate(0deg)',
                          transformOrigin: 'center',
                        }}
                        aria-hidden="true"
                      />
                    </div>
                  </div>
                  {regErrors.origin && (
                    <p role="alert" className="mt-1 flex items-center gap-1.5 pl-3 text-xs font-medium text-danger-700">
                      <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                      {regErrors.origin}
                    </p>
                  )}
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[#1E1035]">Department / Degree Program</label>
                <div className="group relative">
                  <select
                    aria-label="Department / Degree Program"
                    value={regDept}
                    disabled={isIdsPrincipal}
                    aria-readonly={isIdsPrincipal}
                    aria-invalid={!!regErrors.dept}
                    onChange={(e) => {
                      setDeptFocused(false)
                      e.currentTarget.blur()
                      const nextDept = e.target.value
                      setRegDept(nextDept)
                      setSavedManualDept(nextDept)
                      if (regErrors.dept) setRegErrors((prev) => ({ ...prev, dept: undefined }))
                    }}
                    onFocus={() => setDeptFocused(true)}
                    onBlur={() => setDeptFocused(false)}
                    className={cn(
                      'h-10 w-full appearance-none rounded-full bg-[#F1ECF9] pl-3.5 pr-8 text-xs text-[#1E1035] ring-1 ring-inset ring-purple-300/85 focus:bg-white focus:outline-none focus:ring-2 focus:ring-purple-700 transition-all',
                      isIdsPrincipal
                        ? 'cursor-not-allowed bg-[#EAE3F6] text-[#3B2660] ring-purple-300/70 opacity-90'
                        : 'cursor-pointer',
                      !regDept && !isIdsPrincipal && 'text-[#6B7280]',
                      regErrors.dept && 'bg-danger-50/50 ring-danger-500 focus:ring-danger-500',
                    )}
                  >
                    {isIdsPrincipal ? (
                      <option value={IDS_PRINCIPAL_DEPARTMENT}>{IDS_PRINCIPAL_DEPARTMENT}</option>
                    ) : (
                      <>
                        <option value="">Select Department / Degree Program</option>
                        {REGISTRATION_DEPARTMENT_OPTIONS.map((program) => (
                          <option key={program} value={program}>
                            {REGISTRATION_DEPARTMENT_LABELS[program] ?? program}
                          </option>
                        ))}
                      </>
                    )}
                  </select>
                  <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center pr-3">
                    <ChevronDown
                      className={cn(
                        'size-3.5 text-purple-700 transform-gpu transition-all duration-300 [transition-timing-function:cubic-bezier(0.16,1,0.3,1)]',
                        isIdsPrincipal ? 'opacity-45' : !deptFocused && 'group-hover:translate-y-0.5',
                      )}
                      style={{
                        transform: deptFocused && !isIdsPrincipal ? 'rotate(180deg)' : 'rotate(0deg)',
                        transformOrigin: 'center',
                      }}
                      aria-hidden="true"
                    />
                  </div>
                </div>
                {isIdsPrincipal && (
                  <p className="mt-1 pl-3 text-[11px] font-medium text-purple-800">
                    Unit / School and Department are automatically assigned for IDS Principal.
                  </p>
                )}
                {regErrors.dept && (
                  <p role="alert" className="mt-1 flex items-center gap-1.5 pl-3 text-xs font-medium text-danger-700">
                    <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                    {regErrors.dept}
                  </p>
                )}
              </div>

              {/* Password fields relocated below Department */}
              <div>
                <label htmlFor={regPasswordId} className="mb-1 block text-xs font-semibold text-[#1E1035]">
                  Create Password
                </label>
                <div className="relative">
                  <input
                    id={regPasswordId}
                    type={showRegPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    minLength={8}
                    value={regPassword}
                    onChange={(event) => {
                      setRegPassword(event.target.value)
                      setRegErrors((previous) => ({ ...previous, password: undefined }))
                    }}
                    placeholder="Minimum 8 characters"
                    aria-invalid={!!regErrors.password}
                    aria-describedby={regErrors.password ? `${regPasswordId}-error` : undefined}
                    className={cn(
                      'h-10 w-full rounded-full bg-[#F1ECF9] pl-4 pr-11 text-sm text-[#1E1035] ring-1 ring-inset ring-purple-300/85 focus:bg-white focus:outline-none focus:ring-2 focus:ring-purple-700 transition-all',
                      regErrors.password && 'bg-danger-50/50 ring-danger-500 focus:ring-danger-500',
                    )}
                  />
                  <button
                    type="button"
                    onClick={() => setShowRegPassword((prev) => !prev)}
                    aria-label={showRegPassword ? 'Hide password' : 'Show password'}
                    aria-pressed={showRegPassword}
                    className="absolute right-2.5 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-full text-[#6B7280] transition-colors hover:bg-purple-200/60 hover:text-purple-900"
                  >
                    {showRegPassword ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
                  </button>
                </div>
                {regErrors.password ? (
                  <p id={`${regPasswordId}-error`} role="alert" className="mt-1 flex items-center gap-1.5 pl-3 text-xs font-medium text-danger-700">
                    <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                    {regErrors.password}
                  </p>
                ) : (
                  <p className="mt-1 pl-3 text-[11px] text-[#6B7280]">
                    At least 8 characters with 1 uppercase, 1 lowercase, and 1 number.
                  </p>
                )}
              </div>

              <div>
                <label htmlFor={regConfirmPasswordId} className="mb-1 block text-xs font-semibold text-[#1E1035]">
                  Confirm Password
                </label>
                <div className="relative">
                  <input
                    id={regConfirmPasswordId}
                    type={showRegConfirmPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    minLength={8}
                    value={regConfirmPassword}
                    onChange={(event) => {
                      setRegConfirmPassword(event.target.value)
                      setRegErrors((previous) => ({ ...previous, confirmPassword: undefined }))
                    }}
                    placeholder="Re-enter your password"
                    aria-invalid={!!regErrors.confirmPassword}
                    aria-describedby={regErrors.confirmPassword ? `${regConfirmPasswordId}-error` : undefined}
                    className={cn(
                      'h-10 w-full rounded-full bg-[#F1ECF9] pl-4 pr-11 text-sm text-[#1E1035] ring-1 ring-inset ring-purple-300/85 focus:bg-white focus:outline-none focus:ring-2 focus:ring-purple-700 transition-all',
                      regErrors.confirmPassword && 'bg-danger-50/50 ring-danger-500 focus:ring-danger-500',
                    )}
                  />
                  <button
                    type="button"
                    onClick={() => setShowRegConfirmPassword((prev) => !prev)}
                    aria-label={showRegConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                    aria-pressed={showRegConfirmPassword}
                    className="absolute right-2.5 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-full text-[#6B7280] transition-colors hover:bg-purple-200/60 hover:text-purple-900"
                  >
                    {showRegConfirmPassword ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
                  </button>
                </div>
                {regErrors.confirmPassword && (
                  <p id={`${regConfirmPasswordId}-error`} role="alert" className="mt-1 flex items-center gap-1.5 pl-3 text-xs font-medium text-danger-700">
                    <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                    {regErrors.confirmPassword}
                  </p>
                )}
              </div>

              <div className="pt-2">
                <button
                  type="submit"
                  disabled={regBusy}
                  className={cn(
                    'inline-flex h-11 w-full items-center justify-center gap-2 rounded-full px-8 text-sm font-bold text-white transition-all duration-200',
                    'bg-gradient-to-r from-[#5B3A99] via-[#4B2E81] to-[#3D246B] shadow-[0_8px_22px_-6px_rgba(91,58,153,0.60)]',
                    'hover:-translate-y-0.5 hover:from-[#4B2E81] hover:to-[#2A174C] hover:shadow-[0_12px_28px_-6px_rgba(42,23,76,0.75)]',
                    'active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer',
                  )}
                >
                  <span>{regBusy ? 'Verifying with Masterlist…' : 'Verify & Register Account'}</span>
                </button>
              </div>

              <div className="mt-4 text-center text-xs text-[#6B7280]">
                Already have an account?{' '}
                <button
                  type="button"
                  onClick={() => {
                    dismissRegFeedback()
                    setErrors({})
                    setAuthMode('signin')
                  }}
                  className="font-bold text-purple-800 hover:text-purple-950 hover:underline cursor-pointer"
                >
                  Back to Sign In
                </button>
              </div>
            </form>
          </>
        )}

      </div>
    </AuthLayout>
  )
}

function maskEmail(email: string): string {
  const parts = email.split('@')
  if (parts.length !== 2) return email
  const [local, domain] = parts
  if (local.length <= 2) return `${local[0]}****@${domain}`
  return `${local[0]}****${local[local.length - 1]}@${domain}`
}

export function ForgotPasswordPage() {
  const emailId = useId()
  const newPassId = useId()
  const confirmPassId = useId()

  const [recovery] = useState(() => new URLSearchParams(window.location.search))
  const recoveryToken = recovery.get('token')
  const [step, setStep] = useState<'email' | 'code' | 'new_password' | 'success'>(recoveryToken ? 'new_password' : 'email')
  const [email, setEmail] = useState(recovery.get('email') ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // 6-digit verification code states
  const [digits, setDigits] = useState<string[]>(['', '', '', '', '', ''])
  const [countdown, setCountdown] = useState(59)
  const inputRefs = useRef<(HTMLInputElement | null)[]>([])

  // New password states
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showNewPassword, setShowNewPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [passwordError, setPasswordError] = useState<string | null>(null)

  // Countdown timer for code resend
  useEffect(() => {
    if (step !== 'code' || countdown <= 0) return
    const timer = setInterval(() => {
      setCountdown((prev) => (prev > 0 ? prev - 1 : 0))
    }, 1000)
    return () => clearInterval(timer)
  }, [step, countdown])

  // Focus first input on entering code step
  useEffect(() => {
    if (step === 'code') {
      setTimeout(() => inputRefs.current[0]?.focus(), 100)
    }
  }, [step])

  const handleEmailSubmit = async (e: FormEvent) => {
    e.preventDefault()
    const cleanEmail = email.trim().toLowerCase()
    if (!cleanEmail) return setError(MESSAGES.requiredField)
    if (!/^[^@\s]+@msunaawan\.edu\.ph$/i.test(cleanEmail)) {
      return setError('Please enter your official university Gmail address (ending with @msunaawan.edu.ph).')
    }

    setBusy(true)
    setError(null)
    try {
      await api.requestPasswordReset(cleanEmail)
      setDigits(['', '', '', '', '', ''])
      setCountdown(59)
      setStep('code')
    } catch (err) {
      setError(friendlyError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleDigitChange = (index: number, val: string) => {
    const char = val.replace(/\D/g, '').slice(-1)
    const nextDigits = [...digits]
    nextDigits[index] = char
    setDigits(nextDigits)

    if (char && index < 5) {
      inputRefs.current[index + 1]?.focus()
    }
  }

  const handleDigitKeyDown = (index: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace') {
      if (!digits[index] && index > 0) {
        inputRefs.current[index - 1]?.focus()
      } else {
        const nextDigits = [...digits]
        nextDigits[index] = ''
        setDigits(nextDigits)
      }
    } else if (e.key === 'ArrowLeft' && index > 0) {
      inputRefs.current[index - 1]?.focus()
    } else if (e.key === 'ArrowRight' && index < 5) {
      inputRefs.current[index + 1]?.focus()
    }
  }

  const handlePaste = (e: ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault()
    const paste = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6)
    if (!paste) return

    const nextDigits = [...digits]
    for (let i = 0; i < 6; i++) {
      nextDigits[i] = paste[i] || ''
    }
    setDigits(nextDigits)
    const nextFocusIdx = Math.min(paste.length, 5)
    inputRefs.current[nextFocusIdx]?.focus()
  }

  const handleResend = async () => {
    if (countdown > 0 || busy) return
    setBusy(true)
    setError(null)
    try {
      await api.requestPasswordReset(email.trim())
      setCountdown(59)
      setDigits(['', '', '', '', '', ''])
      inputRefs.current[0]?.focus()
    } catch (err) {
      setError(friendlyError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleContinueWithCode = (e: FormEvent) => {
    e.preventDefault()
    if (digits.join('').length === 6) {
      setError(null)
      setStep('new_password')
    }
  }

  const handlePasswordSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setPasswordError(null)
    if (newPassword.length < 8) return setPasswordError('Password must be at least 8 characters.')
    if (newPassword !== confirmPassword) return setPasswordError('Passwords do not match.')

    setBusy(true)
    try {
      await api.confirmPasswordReset(email.trim(), recoveryToken || digits.join(''), newPassword, confirmPassword)
      setStep('success')
    } catch (err) {
      setPasswordError(friendlyError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout>
      <div className="w-full animate-fade-up">
        {step === 'email' && (
          <>
            <Link
              to="/sign-in"
              className="mb-6 inline-flex items-center gap-1.5 text-xs font-semibold text-purple-700 hover:text-purple-900 hover:underline"
            >
              <ArrowLeft className="size-3.5" aria-hidden="true" /> Back to Sign In
            </Link>

            <div className="flex items-center gap-3 sm:gap-3.5">
              <span className="grid size-11 sm:size-12 shrink-0 place-items-center rounded-2xl bg-purple-50 text-purple-700 ring-1 ring-purple-100">
                <KeyRound className="size-5 sm:size-6" aria-hidden="true" />
              </span>
              <h1 className="font-display text-2xl font-bold text-[#1E1035]">Reset your password</h1>
            </div>
            <p className="mt-2 text-sm text-[#6B7280]">
              Enter your institutional email and we’ll send you a 6-digit verification code to create a new password.
            </p>

            <form onSubmit={handleEmailSubmit} noValidate className="mt-6 space-y-4">
              <div>
                <label htmlFor={emailId} className="mb-1.5 block text-xs font-semibold text-[#1E1035]">
                  Institutional Email
                </label>
                <div className="relative">
                  <Mail
                    className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-purple-700/70"
                    aria-hidden="true"
                  />
                  <input
                    id={emailId}
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="Enter your institutional email"
                    aria-invalid={!!error}
                    className={cn(
                      'h-11 w-full rounded-full bg-[#F5F3FA] pl-11 pr-4 text-sm text-[#1E1035] ring-1 ring-inset ring-purple-200/80 transition-all',
                      'placeholder:text-[#6B7280]/75 hover:ring-purple-300 focus:bg-white focus:outline-none focus:ring-2 focus:ring-purple-600',
                      error && 'bg-danger-50/50 ring-danger-500 focus:ring-danger-500',
                    )}
                  />
                </div>
                {error && (
                  <p role="alert" className="mt-1.5 flex items-center gap-1.5 pl-3 text-xs font-medium text-danger-700">
                    <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                    {error}
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={busy}
                aria-busy={busy}
                className={cn(
                  'inline-flex h-11 w-full items-center justify-center gap-2 rounded-full px-8 text-sm font-bold text-white transition-all duration-200',
                  'bg-gradient-to-r from-[#7C3AED] to-[#6B21A8] shadow-[0_8px_20px_-6px_rgba(124,58,237,0.65)]',
                  'hover:-translate-y-0.5 hover:from-purple-700 hover:to-purple-800',
                  'disabled:cursor-not-allowed disabled:opacity-60',
                )}
              >
                {busy ? 'Sending code…' : 'Send Verification Code'}
              </button>
            </form>
          </>
        )}

        {step === 'code' && (
          <>
            <button
              type="button"
              onClick={() => {
                setStep('email')
                setError(null)
              }}
              className="mb-6 inline-flex items-center gap-1.5 text-xs font-semibold text-purple-700 hover:text-purple-900 hover:underline"
            >
              <ArrowLeft className="size-3.5" aria-hidden="true" /> Change Email
            </button>

            <div className="flex items-center gap-3 sm:gap-3.5">
              <span className="grid size-11 sm:size-12 shrink-0 place-items-center rounded-2xl bg-purple-50 text-purple-700 ring-1 ring-purple-100">
                <KeyRound className="size-5 sm:size-6" aria-hidden="true" />
              </span>
              <h1 className="font-display text-2xl font-bold text-[#1E1035]">Enter verification code</h1>
            </div>
            <p className="mt-2 text-sm text-[#6B7280]">
              We sent a 6-digit verification code to <strong className="text-[#1E1035]">{maskEmail(email)}</strong>
            </p>

            <form onSubmit={handleContinueWithCode} noValidate className="mt-6">
              <div>
                <label className="mb-2 block text-xs font-semibold text-[#1E1035]">
                  6-Digit Code
                </label>
                <div className="flex items-center justify-between gap-1.5 sm:gap-2">
                  {digits.map((digit, idx) => (
                    <input
                      key={idx}
                      ref={(el) => {
                        inputRefs.current[idx] = el
                      }}
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      maxLength={1}
                      value={digit}
                      onChange={(e) => handleDigitChange(idx, e.target.value)}
                      onKeyDown={(e) => handleDigitKeyDown(idx, e)}
                      onPaste={idx === 0 ? handlePaste : undefined}
                      aria-label={`Digit ${idx + 1}`}
                      className={cn(
                        'size-11 sm:size-12 rounded-xl text-center text-lg sm:text-xl font-bold transition-all duration-150',
                        'border border-purple-200/90 bg-[#F5F3FA] text-[#1E1035] hover:border-purple-300 focus:border-purple-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-purple-600/30',
                      )}
                    />
                  ))}
                </div>

                <div className="mt-4 flex items-center justify-between text-xs text-[#6B7280]">
                  <span>Didn't get the code?</span>
                  {countdown > 0 ? (
                    <span className="font-medium text-[#6B7280]">
                      Resend in 0:{String(countdown).padStart(2, '0')}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={handleResend}
                      className="font-bold text-purple-700 hover:text-purple-900 hover:underline"
                    >
                      Resend
                    </button>
                  )}
                </div>

                {error && <p role="alert" className="mt-3 text-sm text-danger-700">{error}</p>}
              </div>

              <button
                type="submit"
                disabled={digits.join('').length < 6 || busy}
                aria-busy={busy}
                className={cn(
                  'mt-6 inline-flex h-11 w-full items-center justify-center gap-2 rounded-full px-8 text-sm font-bold text-white transition-all duration-200',
                  'bg-gradient-to-r from-[#7C3AED] to-[#6B21A8] shadow-[0_8px_20px_-6px_rgba(124,58,237,0.65)]',
                  'hover:-translate-y-0.5 hover:from-purple-700 hover:to-purple-800',
                  'disabled:cursor-not-allowed disabled:opacity-50',
                )}
              >
                Continue
              </button>
            </form>
          </>
        )}

        {step === 'new_password' && (
          <>
            <div className="flex items-center gap-3 sm:gap-3.5">
              <span className="grid size-11 sm:size-12 shrink-0 place-items-center rounded-2xl bg-purple-50 text-purple-700 ring-1 ring-purple-100">
                <Lock className="size-5 sm:size-6" aria-hidden="true" />
              </span>
              <h1 className="font-display text-2xl font-bold text-[#1E1035]">Create new password</h1>
            </div>
            <p className="mt-2 text-sm text-[#6B7280]">
              Enter a secure new password for <strong className="text-[#1E1035]">{email}</strong>
            </p>

            <form onSubmit={handlePasswordSubmit} noValidate className="mt-6 space-y-4">
              <div>
                <label htmlFor={newPassId} className="mb-1.5 block text-xs font-semibold text-[#1E1035]">
                  New Password
                </label>
                <div className="relative">
                  <Lock
                    className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-purple-700/70"
                    aria-hidden="true"
                  />
                  <input
                    id={newPassId}
                    type={showNewPassword ? 'text' : 'password'}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Enter new password"
                    className="h-11 w-full rounded-full bg-[#F5F3FA] pl-11 pr-11 text-sm text-[#1E1035] ring-1 ring-inset ring-purple-200/80 transition-all placeholder:text-[#6B7280]/75 hover:ring-purple-300 focus:bg-white focus:outline-none focus:ring-2 focus:ring-purple-600"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword(!showNewPassword)}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[#6B7280] hover:text-[#1E1035]"
                    aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                  >
                    {showNewPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor={confirmPassId} className="mb-1.5 block text-xs font-semibold text-[#1E1035]">
                  Confirm New Password
                </label>
                <div className="relative">
                  <Lock
                    className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-purple-700/70"
                    aria-hidden="true"
                  />
                  <input
                    id={confirmPassId}
                    type={showConfirmPassword ? 'text' : 'password'}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter new password"
                    className="h-11 w-full rounded-full bg-[#F5F3FA] pl-11 pr-11 text-sm text-[#1E1035] ring-1 ring-inset ring-purple-200/80 transition-all placeholder:text-[#6B7280]/75 hover:ring-purple-300 focus:bg-white focus:outline-none focus:ring-2 focus:ring-purple-600"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[#6B7280] hover:text-[#1E1035]"
                    aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}
                  >
                    {showConfirmPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </button>
                </div>
              </div>

              {passwordError && (
                <p role="alert" className="flex items-center gap-1.5 pl-3 text-xs font-medium text-danger-700">
                  <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                  {passwordError}
                </p>
              )}

              <button
                type="submit"
                disabled={busy}
                aria-busy={busy}
                className={cn(
                  'inline-flex h-11 w-full items-center justify-center gap-2 rounded-full px-8 text-sm font-bold text-white transition-all duration-200',
                  'bg-gradient-to-r from-[#7C3AED] to-[#6B21A8] shadow-[0_8px_20px_-6px_rgba(124,58,237,0.65)]',
                  'hover:-translate-y-0.5 hover:from-purple-700 hover:to-purple-800',
                  'disabled:cursor-not-allowed disabled:opacity-60',
                )}
              >
                {busy ? 'Updating…' : 'Save New Password'}
              </button>
            </form>
          </>
        )}

        {step === 'success' && (
          <div>
            <span className="grid size-12 place-items-center rounded-2xl bg-success-50 text-success-600 ring-1 ring-success-100">
              <ShieldCheck className="size-6" aria-hidden="true" />
            </span>
            <h1 className="mt-4 font-display text-2xl font-bold text-[#1E1035]">Password reset successful</h1>
            <p className="mt-2 text-sm leading-relaxed text-[#6B7280]">
              Your password has been securely updated. You can now sign in with your official university email and your new password.
            </p>
            <ButtonLink to="/sign-in" variant="primary" className="mt-6 w-full justify-center rounded-full">
              Return to Sign In
            </ButtonLink>
          </div>
        )}
      </div>
    </AuthLayout>
  )
}

export function SessionExpiredPage() {
  return (
    <AuthLayout>
      <div className="w-full animate-fade-up">
        <span className="grid size-12 place-items-center rounded-2xl bg-warning-50 text-warning-600 ring-1 ring-warning-100">
          <Clock className="size-6" aria-hidden="true" />
        </span>
        <h1 className="mt-4 font-display text-2xl font-bold text-[#1E1035]">
          You were signed out to keep your account safe
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-[#6B7280]">
          We sign you out after 30 minutes without activity. Anything you already submitted has been saved. Please sign in again to continue.
        </p>
        <ButtonLink to="/sign-in" size="lg" className="mt-6 rounded-full" iconRight={ArrowRight}>
          Sign In Again
        </ButtonLink>
      </div>
    </AuthLayout>
  )
}
