--[[
    DutyCam · config/recording.lua — recording rules and automatic triggers

    One recording session per player. Triggers never create duplicate
    sessions: a trigger that fires while recording joins the running session,
    and every contributing trigger is stored in the evidence metadata.

    Trigger kinds
      'level' — active while a condition is true (attached to a callout, in a
                pursuit, lights on…). When the last active trigger ends, the
                session keeps recording for stopDelaySeconds, then stops.
      'pulse' — a one-off event (shot fired, emergency call). Keeps the session
                recording for holdSeconds; repeated pulses extend the hold.

    Common trigger options
      enabled             master switch for this trigger
      kind                'level' | 'pulse' (built-ins have fixed kinds)
      label               shown on overlays and in evidence metadata
      holdSeconds         pulse triggers: keep recording this long after the last pulse
      stopDelaySeconds    level triggers: keep recording this long after it ends
      cooldownSeconds     after a session stops, wait this long before this trigger
                          may start a new one automatically (deferred, not dropped)
      autoActivateCamera  power the camera on if it is off when the trigger fires
      playerCanDisable    players may opt out in Settings → Recording

    Departments can override any trigger option (config/departments.lua →
    recording.triggers). Other resources can register more triggers at
    runtime — see docs/API.md.
]]

Config = Config or {}

Config.Recording = {
    autoTriggersEnabled = true,      -- master switch for every automatic trigger
    minDurationSeconds  = 10,        -- automatic stops are delayed until this length
    maxDurationSeconds  = 900,       -- longer recordings are split into linked segments
    allowManualStop     = true,      -- officers may stop recordings started by triggers
    -- After a manual stop, level triggers that were active are ignored until they end
    -- (prevents an attached callout from instantly restarting the recording).
    manualStopSuppressesActiveTriggers = true,
    stopOnOffDuty       = true,
    stopOnCameraOff     = true,
    -- Sessions started by a trigger require the camera to be on. Triggers with
    -- autoActivateCamera = true power it on first.
    requireCameraOn     = true,
}

Config.Triggers = {
    -- Recording started with the record key/command. autoActivateCamera = true
    -- powers the camera on if it is off; false asks the officer to power it on.
    manual = {
        enabled = true, label = 'Manual',
        autoActivateCamera = true,
    },

    -- Firearm discharge by the officer. Detected on the client (adaptive: every
    -- frame only while a firearm is in hand) AND on the server from OneSync
    -- weaponDamageEvent, so shots are not missed if one source fails.
    weapon_discharge = {
        enabled = true, kind = 'pulse', label = 'Weapon discharge',
        holdSeconds = 60, cooldownSeconds = 0,
        autoActivateCamera = true, playerCanDisable = false,
        detectOnServer = true,
        includeStunGun = false,
        -- Weapons that never trigger (names or hashes). Firearms only by default.
        excludedWeapons = {
            'WEAPON_FIREEXTINGUISHER', 'WEAPON_PETROLCAN', 'WEAPON_HAZARDCAN',
            'WEAPON_FERTILIZERCAN', 'WEAPON_FLARE', 'WEAPON_FLAREGUN',
            'WEAPON_SNOWBALL', 'WEAPON_BALL',
        },
    },

    -- ERS (Emergency Response Simulator) — only active when ERS is installed.
    ers_callout = {
        enabled = true, kind = 'level', label = 'ERS callout',
        stopDelaySeconds = 30, cooldownSeconds = 0, autoActivateCamera = true,
    },
    ers_pursuit = {
        enabled = true, kind = 'level', label = 'Pursuit',
        stopDelaySeconds = 30, cooldownSeconds = 0, autoActivateCamera = true,
    },
    ers_pullover = {
        enabled = true, kind = 'level', label = 'Traffic stop',
        stopDelaySeconds = 15, cooldownSeconds = 0, autoActivateCamera = true,
    },
    -- Legacy TRACKING trigger. Current ERS releases removed the export this
    -- depends on; DutyCam enables it only if the export is detected at runtime.
    ers_tracking = {
        enabled = true, kind = 'level', label = 'Tracking unit',
        stopDelaySeconds = 60, cooldownSeconds = 0, autoActivateCamera = true,
    },

    -- Night Shifts MDT/CAD: recording while assigned to an active CAD call.
    cad_call = {
        enabled = false, kind = 'level', label = 'CAD call',
        stopDelaySeconds = 30, cooldownSeconds = 0, autoActivateCamera = true,
    },

    -- Emergency lights / siren on, as driver of an emergency-class vehicle.
    emergency_lights = {
        enabled = false, kind = 'level', label = 'Emergency lights',
        stopDelaySeconds = 20, cooldownSeconds = 10, autoActivateCamera = false,
        playerCanDisable = true,
    },

    -- Fired by other resources (e.g. a standalone 911 script) via the API.
    emergency_call = {
        enabled = true, kind = 'pulse', label = 'Emergency call',
        holdSeconds = 120, cooldownSeconds = 0, autoActivateCamera = true,
    },

    -- Short recording when a player goes on or off duty.
    duty_change = {
        enabled = false, kind = 'pulse', label = 'Duty change',
        holdSeconds = 10, cooldownSeconds = 0, autoActivateCamera = false,
    },
}

--[[
    Administrator-defined triggers — no code required.
    Each listens to an existing event from another resource.

      id          unique id (letters, digits, underscore)
      side        'server' : AddEventHandler on the server. The player is the
                             event source (net events) or argument #playerArg.
                  'client' : AddEventHandler on each client; the local player
                             reports it to the server (rate-limited).
      event       event name to listen to
      action      'pulse' | 'start' | 'stop'  (start/stop drive a level trigger)
      playerArg   server side only: 1-based argument holding the player server id
                  (omit for net events, where the source is used)
]]
Config.CustomTriggers = {
    --[[
    {
        id = 'panic_button', kind = 'pulse', label = 'Panic button',
        holdSeconds = 300, autoActivateCamera = true,
        listen = { { side = 'server', event = 'mypanic:server:pressed', action = 'pulse', playerArg = 1 } },
    },
    {
        id = 'traffic_stop', kind = 'level', label = 'Traffic stop',
        stopDelaySeconds = 20, autoActivateCamera = true,
        listen = {
            { side = 'client', event = 'mytrafficstop:client:started', action = 'start' },
            { side = 'client', event = 'mytrafficstop:client:ended',   action = 'stop' },
        },
    },
    ]]
}
