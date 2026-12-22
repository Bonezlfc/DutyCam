--[[
    DutyCam · config/profiles.lua — bodycam overlay profiles

    A profile is pure data: you can add your own here without touching any
    DutyCam source code. The same profile drives the on-screen overlay AND the
    overlay burned into evidence footage, so what officers see is what is saved.

    ── Layouts ──────────────────────────────────────────────────────────────
      'float'  floating outlined text in a corner (no box)
      'bar'    full-width strip at the top or bottom edge
      'panel'  compact boxed panel in a corner

    ── Lines ────────────────────────────────────────────────────────────────
      Each line is { field = <visibility key>, text = <template>, tone = <tone> }
        field : players can hide a line in Settings → Display if the matching
                preference is player-configurable (config/preferences.lua → show)
                keys: datetime, device, unit, officer, department, status, trigger, community
        tone  : 'primary' | 'secondary' | 'muted' | 'accent' | 'alert'
        recDot = true puts the blinking REC indicator at the start of the line.
      Placeholders:
        {date} {time} {tz} {elapsed} {status}
        {unitId} {callsign} {badge} {name} {abbr} {department} {service}
        {cameraId} {model} {trigger} {incident} {community}
      A line whose placeholders all resolve empty is skipped automatically.

    ── Sounds ───────────────────────────────────────────────────────────────
      File names in dutycam-core/html/sounds/ (built-ins) or
      dutycam-core/html/sounds/custom/ (yours: .wav/.ogg/.mp3, any name).
      Keys: powerOn, powerOff, recordStart, recordStop, beep

    ── Logo (optional) ──────────────────────────────────────────────────────
      logo = 'coil.svg'              a file in dutycam-core/html/assets/logos/
                                     (or 'custom/<file>' for your own .svg/.png/.webp)
      logoSize = 28                  height in pixels at 100 % scale (12–96)
      logoPlacement = 'top'          'top' (above the text) | 'leading' (before it)
                                     | 'trailing' (after it) | 'none'
      The logo is drawn on screen and burned into evidence footage.
      Bundled (artwork by Bonez Workshop, white versions for overlays):
        coil.svg, coil_aperture.svg, celltowa.svg, celltowa_emblem.svg,
        alibyte.svg, alibyte_emblem.svg,
        dutycam.svg, dutycam_emblem.svg (DutyCam's own logo)

    ── Theme ────────────────────────────────────────────────────────────────
      Colours accept #RGB, #RRGGBB, #RRGGBBAA or rgba(r, g, b, a).
      font: 'mono' (Cascadia Mono / Consolas), 'condensed' (Bahnschrift),
            'ui' (Segoe UI Variable / Segoe UI)

    The built-in looks are original designs. "AXON-inspired" and
    "Motorola-inspired" describe the general arrangement only; no real-world
    trademarks or logos are used. The bundled logos were drawn by Bonez
    Development: Coil and CellTowa are brand names from the GTA universe,
    Alibyte is an original fan-made brand. Remove the logo line (or set
    logoPlacement = 'none') to run without one.
]]

Config = Config or {}

Config.Profiles = {
    -- AXON-inspired: floating monospace text with a hard outline, top corner.
    sentinel = {
        label = 'Sentinel',
        description = 'Floating outlined text in a corner. Inspired by modern Axon-style cameras.',
        layout = 'float',
        positions = { 'top-right', 'top-left', 'bottom-right', 'bottom-left' },
        defaultPosition = 'top-right',
        model = 'DUTYCAM S3',
        logo = 'coil.svg',
        logoSize = 30,
        logoPlacement = 'top',
        dateFormat = 'YYYY-MM-DD',
        timeFormat = '24h',
        blinkMs = 900,
        theme = {
            font = 'mono',
            primary = '#FFFFFF', secondary = '#E5E7EB', muted = '#C7CDD6',
            accent = '#FACC15', alert = '#F97316', rec = '#EF4444',
            background = 'transparent', border = 'transparent',
            outline = true,
        },
        lines = {
            { field = 'datetime',   text = '{date} {time} {tz}', tone = 'primary', recDot = true },
            { field = 'device',     text = '{model}  {cameraId}', tone = 'secondary' },
            { field = 'unit',       text = 'UNIT {unitId}', tone = 'secondary' },
            { field = 'department', text = '{abbr}', tone = 'muted' },
            { field = 'officer',    text = '{name} #{badge}', tone = 'muted' },
            { field = 'trigger',    text = '▲ {trigger}', tone = 'accent' },
        },
        sounds = {
            powerOn = 'sentinel_power_on.wav', powerOff = 'sentinel_power_off.wav',
            recordStart = 'sentinel_rec_start.wav', recordStop = 'sentinel_rec_stop.wav',
            beep = 'sentinel_beep.wav',
        },
    },

    -- Motorola-inspired: a full-width information strip.
    vanguard = {
        label = 'Vanguard',
        description = 'Full-width information strip. Inspired by Motorola-style cameras.',
        layout = 'bar',
        positions = { 'top', 'bottom' },
        defaultPosition = 'top',
        model = 'DC-V2',
        logo = 'celltowa.svg',
        logoSize = 18,
        logoPlacement = 'leading',
        dateFormat = 'DD/MM/YYYY',
        timeFormat = '24h',
        blinkMs = 1000,
        theme = {
            font = 'mono',
            primary = '#F3F4F6', secondary = '#D1D5DB', muted = '#9CA3AF',
            accent = '#60A5FA', alert = '#FBBF24', rec = '#EF4444',
            background = 'rgba(10, 12, 16, 0.72)', border = 'rgba(255, 255, 255, 0.08)',
            outline = false,
        },
        lines = {
            { field = 'unit',       text = 'U:{unitId}', tone = 'primary' },
            { field = 'datetime',   text = '{date}  {time}', tone = 'primary' },
            { field = 'device',     text = '{model}-{cameraId}', tone = 'secondary' },
            { field = 'department', text = '{abbr}', tone = 'secondary' },
            { field = 'officer',    text = '{name}', tone = 'muted' },
            { field = 'trigger',    text = '{trigger}', tone = 'accent' },
            { field = 'status',     text = '{status} {elapsed}', tone = 'alert', recDot = true },
        },
        sounds = {
            powerOn = 'vanguard_power_on.wav', powerOff = 'vanguard_power_off.wav',
            recordStart = 'vanguard_rec_start.wav', recordStop = 'vanguard_rec_stop.wav',
            beep = 'vanguard_beep.wav',
        },
    },

    -- Generic: compact boxed panel.
    standard = {
        label = 'Standard',
        description = 'Compact boxed panel with a status header. Works for any service.',
        layout = 'panel',
        positions = { 'top-right', 'top-left', 'bottom-right', 'bottom-left' },
        defaultPosition = 'top-left',
        model = 'DUTYCAM',
        logo = 'alibyte.svg',
        logoSize = 20,
        logoPlacement = 'top',
        dateFormat = 'YYYY-MM-DD',
        timeFormat = '24h',
        blinkMs = 900,
        theme = {
            font = 'condensed',
            primary = '#E2E8F0', secondary = '#CBD5E1', muted = '#94A3B8',
            accent = '#38BDF8', alert = '#F59E0B', rec = '#F43F5E',
            background = 'rgba(8, 13, 24, 0.86)', border = '#2563EB',
            outline = false,
        },
        lines = {
            { field = 'status',     text = '{status}  {elapsed}', tone = 'alert', recDot = true },
            { field = 'datetime',   text = '{date}  {time}', tone = 'primary' },
            { field = 'unit',       text = 'UNIT {unitId}  {abbr}', tone = 'accent' },
            { field = 'officer',    text = '{name}', tone = 'secondary' },
            { field = 'device',     text = 'CAM {cameraId}', tone = 'muted' },
            { field = 'trigger',    text = '› {trigger}', tone = 'alert' },
        },
        sounds = {
            powerOn = 'standard_power_on.wav', powerOff = 'standard_power_off.wav',
            recordStart = 'standard_rec_start.wav', recordStop = 'standard_rec_stop.wav',
            beep = 'standard_beep.wav',
        },
    },

    --[[ Example custom profile (copy, rename and edit):
    highway = {
        label = 'Highway',
        description = 'Yellow-accented strip for traffic units.',
        layout = 'bar',
        positions = { 'bottom', 'top' },
        defaultPosition = 'bottom',
        model = 'HP-CAM',
        dateFormat = 'MM/DD/YYYY',
        timeFormat = '12h',
        blinkMs = 800,
        theme = { font = 'condensed', primary = '#FFFFFF', secondary = '#E5E7EB', muted = '#A1A1AA',
                  accent = '#FDE047', alert = '#FB923C', rec = '#EF4444',
                  background = 'rgba(0,0,0,0.6)', border = '#FDE047', outline = false },
        lines = {
            { field = 'unit', text = '{abbr} {unitId}', tone = 'accent' },
            { field = 'datetime', text = '{date} {time}', tone = 'primary' },
            { field = 'status', text = '{status} {elapsed}', tone = 'alert', recDot = true },
        },
        sounds = { powerOn = 'standard_power_on.wav', powerOff = 'standard_power_off.wav',
                   recordStart = 'custom/my_rec_on.ogg', recordStop = 'custom/my_rec_off.ogg',
                   beep = 'standard_beep.wav' },
    },
    ]]
}
