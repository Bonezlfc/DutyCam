--[[
    ██████  DutyCam — Record. Review. Preserve.
    dutycam-core · config/general.lua · Bonez Workshop

    Server-only configuration. Clients never download this file: the server
    validates it on start, then sends each player only what their client needs.
    Invalid values are reported in the server console with the exact setting
    path and fall back to the documented default.

    Full reference: docs/CONFIGURATION.md
]]

Config = Config or {}

-- ─────────────────────────────────────────────────────────────────────────────
--  Branding
-- ─────────────────────────────────────────────────────────────────────────────
Config.Branding = {
    -- Shown in the settings app footer and on burned-in evidence footage.
    communityName = 'San Andreas Emergency Services',
}

-- ─────────────────────────────────────────────────────────────────────────────
--  Localization, logging & debugging
-- ─────────────────────────────────────────────────────────────────────────────
Config.Locale = 'en'                 -- file in locales/ (en.lua → 'en')

Config.Logging = {
    level = 'info',                  -- 'debug' | 'info' | 'warn' | 'error' | 'critical'
    -- Player identifiers (license, discord…) are shortened in logs unless true.
    showFullIdentifiers = false,
}

Config.Debug = false                 -- true = level 'debug' + extra state traces

-- ─────────────────────────────────────────────────────────────────────────────
--  Commands & key bindings
--  Players can rebind keys in: Settings → Key Bindings → FiveM.
--  Set a command to false to disable it entirely.
-- ─────────────────────────────────────────────────────────────────────────────
Config.Commands = {
    settings     = 'dutycam',        -- open the DutyCam settings app
    toggleCamera = 'dutycamtoggle',  -- power the body camera on / off
    record       = 'dutycamrec',     -- start / stop a manual recording
    duty         = 'dutycamduty',    -- go on / off duty with DutyCam's built-in duty system
}

Config.Keybinds = {
    settings     = 'LBRACKET',       -- [
    toggleCamera = 'RBRACKET',       -- ]
    record       = 'F6',
    -- Legacy behaviour: the camera toggle key also starts/stops a manual recording.
    toggleStartsRecording = false,
}

-- ─────────────────────────────────────────────────────────────────────────────
--  Camera power
-- ─────────────────────────────────────────────────────────────────────────────
Config.Camera = {
    requireDuty         = true,      -- camera can only be powered on while on duty
    autoOnWhenOnDuty    = false,     -- power on automatically when the player goes on duty
    autoOffWhenOffDuty  = true,      -- power off (and stop recording) when going off duty
    bootTimeMs          = 1200,      -- power-on "boot" indicator duration
}

-- ─────────────────────────────────────────────────────────────────────────────
--  Overlay behaviour (appearance lives in config/profiles.lua)
-- ─────────────────────────────────────────────────────────────────────────────
Config.Overlay = {
    -- 'recording' : overlay only while recording (legacy behaviour)
    -- 'active'    : overlay whenever the camera is powered on (READY / REC)
    showWhen        = 'active',
    hideInPauseMenu = true,
}

-- ─────────────────────────────────────────────────────────────────────────────
--  Periodic recording beep (heard by players near a recording camera)
-- ─────────────────────────────────────────────────────────────────────────────
Config.Beep = {
    enabled         = true,
    intervalSeconds = 120,           -- legacy default: 2 minutes
    range           = 15.0,          -- metres
    volume          = 0.35,          -- 0.0 – 1.0, attenuated with distance
}

-- ─────────────────────────────────────────────────────────────────────────────
--  Camera sounds for nearby players: power on/off and recording start/stop,
--  played in the wearer's camera sounds. The wearer always hears their own
--  (player settings: power and record sounds).
-- ─────────────────────────────────────────────────────────────────────────────
Config.NearbySounds = {
    enabled = true,
    range   = 15.0,                  -- metres
    volume  = 0.5,                   -- 0.0 – 1.0 up close, fading with distance
}

-- ─────────────────────────────────────────────────────────────────────────────
--  Notifications
-- ─────────────────────────────────────────────────────────────────────────────
Config.Notifications = {
    -- 'dutycam' : built-in toasts (default, no dependency)
    -- 'native'  : GTA feed notifications
    -- 'event'   : TriggerEvent(customEvent, payload) on the client so you can
    --             route notifications to any standalone notification resource.
    provider    = 'dutycam',
    customEvent = 'dutycam:notify',  -- only used when provider = 'event'
    position    = 'top-right',       -- 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left' | 'top-center'
    durationMs  = 4500,
}

-- ─────────────────────────────────────────────────────────────────────────────
--  Duty
--  DutyCam includes a standalone duty system. ERS and Night Shifts MDT can also
--  put a player on duty (see config/integrations.lua). A player is on duty when
--  ANY enabled source says so.
-- ─────────────────────────────────────────────────────────────────────────────
Config.Duty = {
    sources = {
        dutycam     = true,          -- the /dutycamduty command and the Duty tab
        ers         = true,          -- ERS shift (if ERS is installed)
        nightshifts = true,          -- Night Shifts MDT shift (if installed)
        api         = true,          -- other resources via exports SetDuty
    },
    -- Department used when a source does not specify one (nil = none).
    defaultDepartment = nil,
    announce = true,                 -- notify the player when duty changes
    -- When true, a shift reported by ERS / Night Shifts only counts if the
    -- player also has the ACE permission of the mapped department
    -- (dutycam.department.<id>). When false, the integration is trusted.
    requirePermissionForIntegrations = false,
}

-- ─────────────────────────────────────────────────────────────────────────────
--  Officer identity
-- ─────────────────────────────────────────────────────────────────────────────
Config.Identity = {
    allowSelfEdit = true,            -- players may edit their own name/callsign/badge
    -- Highest priority first. Sources: 'nightshifts', 'profile', 'fivem'
    nameSources     = { 'profile', 'nightshifts', 'fivem' },
    callsignSources = { 'nightshifts', 'profile' },
    maxNameLength     = 40,
    maxCallsignLength = 16,
    maxBadgeLength    = 12,
}
