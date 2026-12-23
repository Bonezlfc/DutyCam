--[[
    DutyCam · config/preferences.lua — player-configurable vs. enforced settings

    Every setting has a default. Set  locked = true  to ENFORCE the default:
    players then see the setting with a lock icon and cannot change it, and
    the server rejects attempts to change it.

    Preferences are stored on the server per player (license identifier), so
    they follow the player between PCs and survive reconnects.
]]

Config = Config or {}

Config.Preferences = {
    -- Camera
    profile        = { default = 'department', locked = false },   -- 'department' = department default
    overlayVisible = { default = true,  locked = false },
    position       = { default = 'profile', locked = false },      -- 'profile' = profile default
    scale          = { default = 100, min = 60, max = 160, locked = false },   -- percent
    offsetX        = { default = 0, min = -25, max = 25, locked = false },     -- % of screen width
    offsetY        = { default = 0, min = -25, max = 25, locked = false },     -- % of screen height

    -- Audio
    volume         = { default = 70, min = 0, max = 100, locked = false },     -- percent
    powerSounds    = { default = true, locked = false },
    recordSounds   = { default = true, locked = false },
    ownBeep        = { default = true, locked = false },   -- hear your own periodic beep
    hearOtherCues  = { default = true, locked = false },   -- hear nearby cameras power on/off and start/stop
    hearOtherBeeps = { default = true, locked = false },   -- hear nearby officers' beeps

    -- Date & time
    dateFormat = { default = 'profile', locked = false,
                   options = { 'profile', 'YYYY-MM-DD', 'MM/DD/YYYY', 'DD/MM/YYYY', 'DD.MM.YYYY' } },
    timeFormat = { default = 'profile', locked = false, options = { 'profile', '24h', '12h' } },
    timezone   = { default = 'server', locked = false, options = { 'server', 'utc', 'local' } },

    -- Overlay lines (keys match the 'field' of profile lines)
    show = {
        datetime   = { default = true, locked = true },   -- timestamps are evidence-critical
        device     = { default = true, locked = false },
        unit       = { default = true, locked = false },
        officer    = { default = true, locked = false },
        department = { default = true, locked = false },
        status     = { default = true, locked = true },
        trigger    = { default = true, locked = false },
        community  = { default = false, locked = false },
    },
}
