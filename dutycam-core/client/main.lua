--[[
    DutyCam · client/main.lua
    Receives authoritative state from the server, drives the NUI and plays
    cues. The client never decides camera/recording/duty state on its own:
    it only sends requests that the server validates.
]]

DC = DC or {}
DC.ready = false            -- init received
DC.nuiReady = false
DC.config = nil
DC.strings = {}
DC.perms = {}
DC.state = nil
DC.serverOffset = 0         -- serverTime - GetGameTimer() at last sync
DC.overlayHidden = false    -- temporary hide via export / pause menu
DC.settingsOpen = false
DC.listeners = {}

local RESOURCE = GetCurrentResourceName()
local pendingReplies = {}

function DC.serverNow()
    return GetGameTimer() + DC.serverOffset
end

function DC.t(key, vars)
    local s = DC.strings[key] or key
    if vars then
        s = s:gsub('{(%w+)}', function(k) return vars[k] ~= nil and tostring(vars[k]) or '' end)
    end
    return s
end

function DC.debug(msg)
    if DC.config and DC.config.debug then print(('[dutycam-core] %s'):format(msg)) end
end

function DC.nui(msgType, payload)
    payload = payload or {}
    payload.type = msgType
    SendNUIMessage(payload)
end

local function emitClientState()
    TriggerEvent('dutycam:v1:client:state', DC.state)
end

-- ── Server → client ───────────────────────────────────────────────────────

RegisterNetEvent('dutycam:core:init', function(data)
    if type(data) ~= 'table' or data.v ~= 1 then return end
    local first = not DC.ready
    DC.config = data.config
    DC.strings = data.strings or {}
    DC.perms = data.perms or {}
    DC.allowedDepartments = data.allowedDepartments or {}
    DC.serverTimeZone = data.serverTimeZone
    DC.triggers = data.triggers or {}
    DC.listeners = data.listeners or {}
    DC.applyState(data.state, true)
    DC.ready = true
    DC.nui('init', {
        config = DC.config, strings = DC.strings, perms = DC.perms,
        allowedDepartments = DC.allowedDepartments, triggers = DC.triggers,
        state = DC.state, resource = RESOURCE, version = GetResourceMetadata(RESOURCE, 'version', 0),
        serverTimeZone = data.serverTimeZone,
        integrations = {
            ers = DC.config.integrations.ers.enabled and GetResourceState(DC.config.integrations.ers.resource) == 'started',
            nightshifts = DC.config.integrations.nightshifts.enabled and GetResourceState(DC.config.integrations.nightshifts.resource) == 'started',
        },
    })
    if first then
        DC.registerCommands()
        DC.startDetectors()
        DC.registerClientListeners()
        TriggerEvent('dutycam:v1:client:ready')
    end
end)

--- Applies a state snapshot from the server.
function DC.applyState(st, silent)
    if type(st) ~= 'table' then return end
    if st.serverTime then DC.serverOffset = st.serverTime - GetGameTimer() end
    local prev = DC.state
    DC.state = st
    if not silent and st.cue then DC.playCue(st.cue) end
    DC.nui('state', { state = st })
    DC.onStateChanged(prev, st)
    emitClientState()
end

RegisterNetEvent('dutycam:core:state', function(st)
    if type(st) ~= 'table' or st.v ~= 1 then return end
    DC.applyState(st, false)
end)

RegisterNetEvent('dutycam:core:notify', function(n)
    if type(n) ~= 'table' or type(n.text) ~= 'string' then return end
    DC.notify(n.text, n.type)
end)

RegisterNetEvent('dutycam:core:reply', function(r)
    if type(r) ~= 'table' then return end
    DC.nui('reply', { reply = r })
end)

RegisterNetEvent('dutycam:core:chooseDepartment', function()
    DC.openSettings('duty')
end)

-- ── Notifications ─────────────────────────────────────────────────────────

function DC.notify(text, kind)
    local provider = DC.config and DC.config.notifications and DC.config.notifications.provider or 'dutycam'
    if provider == 'native' then
        BeginTextCommandThefeedPost('STRING')
        AddTextComponentSubstringPlayerName(text)
        EndTextCommandThefeedPostTicker(false, false)
    elseif provider == 'event' then
        TriggerEvent(DC.config.notifications.customEvent, text, kind or 'info')
    else
        DC.nui('notify', { text = text, kind = kind or 'info' })
    end
end

-- ── Settings menu ─────────────────────────────────────────────────────────

function DC.openSettings(tab)
    if not DC.ready then return end
    if not DC.perms.settings and not DC.perms.duty and not DC.perms.use then
        DC.notify(DC.t('settings_denied'), 'error')
        return
    end
    DC.settingsOpen = true
    SetNuiFocus(true, true)
    DC.nui('open', { tab = tab })
end

function DC.closeSettings()
    DC.settingsOpen = false
    SetNuiFocus(false, false)
    DC.nui('close')
end

-- ── NUI → client ──────────────────────────────────────────────────────────

local function cb(name, handler)
    RegisterNUICallback(name, function(data, respond)
        local ok, result = pcall(handler, type(data) == 'table' and data or {})
        if not ok then
            print(('[dutycam-core] NUI callback %s failed: %s'):format(name, tostring(result)))
            respond({ ok = false })
            return
        end
        respond(result or { ok = true })
    end)
end

cb('ready', function()
    DC.nuiReady = true
    return { ok = true }
end)

cb('close', function()
    DC.closeSettings()
end)

cb('prefs', function(d)
    if d.reset then
        TriggerServerEvent('dutycam:core:prefs', { reset = true, req = d.req })
    elseif type(d.changes) == 'table' then
        TriggerServerEvent('dutycam:core:prefs', { changes = d.changes, req = d.req })
    end
end)

cb('profile', function(d)
    if type(d.profile) == 'table' then
        TriggerServerEvent('dutycam:core:profile', { profile = d.profile, req = d.req })
    end
end)

cb('duty', function(d)
    TriggerServerEvent('dutycam:core:duty', { action = d.action, department = d.department, req = d.req })
end)

cb('camera', function(d)
    TriggerServerEvent('dutycam:core:camera', { action = d.action or 'toggle' })
end)

cb('record', function(d)
    TriggerServerEvent('dutycam:core:record', { action = d.action or 'toggle' })
end)

-- ── Startup ───────────────────────────────────────────────────────────────

CreateThread(function()
    -- Wait for the NUI page (max 10 s), then ask the server for our state.
    local waited = 0
    while not DC.nuiReady and waited < 10000 do
        Wait(100)
        waited = waited + 100
    end
    while not NetworkIsPlayerActive(PlayerId()) do Wait(250) end
    local attempts = 0
    while not DC.ready and attempts < 10 do
        TriggerServerEvent('dutycam:core:hello', { v = 1 })
        attempts = attempts + 1
        Wait(3000)
    end
end)

AddEventHandler('onResourceStop', function(name)
    if name ~= RESOURCE then return end
    if DC.settingsOpen then SetNuiFocus(false, false) end
end)
