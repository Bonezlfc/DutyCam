--[[
    DutyCam Evidence · client/main.lua
    Opens the evidence platform and relays its requests to the server. The
    client holds no evidence data and makes no access decisions: every
    request is checked on the server.
]]

DCE = DCE or {}
DCE.ready = false
DCE.nuiReady = false
DCE.open = false
DCE.hello = nil
DCE.coreResource = 'dutycam-core'

local RESOURCE = GetCurrentResourceName()
local pending = {}       -- reqId -> { respond, expires }
local reqSeq = 0
local registered = false
local openRequested = false

function DCE.nui(msgType, payload)
    payload = payload or {}
    payload.type = msgType
    SendNUIMessage(payload)
end

function DCE.notify(text, kind)
    -- Prefer DutyCam core's toasts; fall back to the GTA feed.
    local ok = pcall(function() exports[DCE.coreResource]:Notify(text, kind or 'info') end)
    if ok then return end
    BeginTextCommandThefeedPost('STRING')
    AddTextComponentSubstringPlayerName(text)
    EndTextCommandThefeedPostTicker(false, false)
end

-- ── Opening and closing ───────────────────────────────────────────────────

--- This resource's HTTP endpoint as the client reaches it (nil if unknown).
function DCE.httpBase()
    local endpoint = GetCurrentServerEndpoint()
    if not endpoint or endpoint == '' then return nil end
    return ('http://%s/%s'):format(endpoint, RESOURCE)
end

local function setOpen(open)
    DCE.open = open
    SetNuiFocus(open, open)
    SetNuiFocusKeepInput(false)
    if open then
        DCE.nui('app:open', { baseUrl = DCE.httpBase() })
    else
        DCE.nui('app:close')
    end
end

function DCE.requestOpen()
    if DCE.open then setOpen(false) return end
    if openRequested then return end
    openRequested = true
    TriggerServerEvent('dutycam:evidence:open')
    SetTimeout(5000, function() openRequested = false end)
end

RegisterNetEvent('dutycam:evidence:open', function(r)
    openRequested = false
    if type(r) ~= 'table' or r.v ~= 1 then return end
    if not r.ok then
        if r.message then DCE.notify(r.message, 'error') end
        return
    end
    if not DCE.nuiReady then return end
    setOpen(true)
end)

-- ── Commands ──────────────────────────────────────────────────────────────

local function registerCommands(h)
    if registered or not h.command then return end
    registered = true
    RegisterCommand(h.command, function() DCE.requestOpen() end, false)
    if h.key and h.key ~= '' then
        RegisterKeyMapping(h.command, h.keyLabel or 'DutyCam evidence', 'keyboard', h.key)
    end
    TriggerEvent('chat:addSuggestion', '/' .. h.command, h.suggestion or '')
end

RegisterNetEvent('dutycam:evidence:hello', function(h)
    if type(h) ~= 'table' or h.v ~= 1 then return end
    DCE.hello = h
    if type(h.coreResource) == 'string' and h.coreResource ~= '' then DCE.coreResource = h.coreResource end
    DCE.ready = true
    registerCommands(h)
end)

-- ── NUI ↔ server request relay ────────────────────────────────────────────

local TIMEOUT_MS = { ['media.read'] = 45000, verify = 30000, list = 20000, dashboard = 20000, storage = 20000 }

RegisterNUICallback('ready', function(_, respond)
    DCE.nuiReady = true
    respond({ ok = true, resource = RESOURCE })
end)

RegisterNUICallback('close', function(_, respond)
    if DCE.open then setOpen(false) end
    respond({ ok = true })
end)

RegisterNUICallback('rpc', function(data, respond)
    if type(data) ~= 'table' or type(data.action) ~= 'string' then
        respond({ ok = false, error = 'bad_request' })
        return
    end
    reqSeq = reqSeq + 1
    local reqId = reqSeq
    pending[reqId] = { respond = respond, expires = GetGameTimer() + (TIMEOUT_MS[data.action] or 12000) }
    TriggerServerEvent('dutycam:evidence:rpc', reqId, data.action, data.data or {})
end)

RegisterNetEvent('dutycam:evidence:rpc', function(r)
    if type(r) ~= 'table' or type(r.reqId) ~= 'number' then return end
    local p = pending[r.reqId]
    if not p then return end
    pending[r.reqId] = nil
    r.reqId = nil
    p.respond(r)
end)

-- Expire requests the server never answered (e.g. a resource restart).
CreateThread(function()
    while true do
        Wait(1000)
        local now = GetGameTimer()
        for id, p in pairs(pending) do
            if now > p.expires then
                pending[id] = nil
                p.respond({ ok = false, error = 'timeout' })
            end
        end
    end
end)

RegisterNetEvent('dutycam:evidence:chat', function(m)
    if type(m) ~= 'table' or type(m.text) ~= 'string' then return end
    TriggerEvent('chat:addMessage', {
        color = { 244, 196, 48 },
        multiline = true,
        args = { (DCE.hello and DCE.hello.chatPrefix) or 'Evidence', m.text },
    })
end)

RegisterNetEvent('dutycam:evidence:notify', function(m)
    if type(m) ~= 'table' or type(m.text) ~= 'string' then return end
    DCE.notify(m.text, m.kind)
end)

-- ── Start-up ──────────────────────────────────────────────────────────────

CreateThread(function()
    while not NetworkIsSessionStarted() do Wait(250) end
    -- The server may still be starting; ask until it answers.
    local tries = 0
    while not DCE.ready and tries < 30 do
        TriggerServerEvent('dutycam:evidence:hello')
        tries = tries + 1
        Wait(2000 + tries * 500)
    end
end)

AddEventHandler('onResourceStop', function(name)
    if name ~= RESOURCE then return end
    if DCE.open then SetNuiFocus(false, false) end
end)
