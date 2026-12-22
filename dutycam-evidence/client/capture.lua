--[[
    DutyCam Evidence · client/capture.lua
    Relays capture commands between the server and the recorder running in
    this resource's NUI page (html/js/capture/*). The server decides when a
    recording starts and stops; this file only passes messages along and
    adds what only the game client knows (street, zone, server endpoint).
]]

DCE = DCE or {}

local active = nil   -- { id, startedAt }

local function label(text)
    if not text or text == '' or text == 'NULL' then return nil end
    return text
end

local function location()
    local c = GetEntityCoords(PlayerPedId())
    local s1, s2 = GetStreetNameAtCoord(c.x, c.y, c.z)
    local loc = {
        street = label(GetStreetNameFromHashKey(s1)),
        crossing = s2 ~= 0 and label(GetStreetNameFromHashKey(s2)) or nil,
        zone = label(GetLabelText(GetNameOfZone(c.x, c.y, c.z))),
    }
    return loc
end

local function overlayState()
    local ok, st = pcall(function() return exports[DCE.coreResource]:GetOverlayState() end)
    if not ok or type(st) ~= 'table' then return nil end
    -- Server time "now" in ms, so the recorder's burned-in clock matches the
    -- server clock regardless of this PC's clock.
    st.serverNow = GetGameTimer() + (st.serverOffset or 0)
    st.serverOffset = nil
    return st
end

local function sendServer(op, data)
    TriggerServerEvent('dutycam:evidence:capture', op, data)
end

local function uploadBase(transport)
    if type(transport.baseUrl) == 'string' and transport.baseUrl ~= '' then
        return (transport.baseUrl:gsub('/+$', ''))
    end
    return DCE.httpBase()
end

-- ── Server → recorder ─────────────────────────────────────────────────────

RegisterNetEvent('dutycam:evidence:capture', function(m)
    if type(m) ~= 'table' or m.v ~= 1 or type(m.op) ~= 'string' then return end

    if m.op == 'start' then
        if not DCE.nuiReady then
            sendServer('error', { id = m.id, code = 'nui_unavailable', message = 'Evidence interface not loaded' })
            return
        end
        local t = m.transport or {}
        local base = t.mode ~= 'game' and uploadBase(t) or nil
        active = { id = m.id }
        DCE.nui('capture:start', {
            id = m.id,
            settings = m.settings,
            startedAt = m.startedAt,
            serverNow = m.serverTime,
            transport = {
                mode = (t.mode == 'http' or t.mode == 'game') and t.mode or 'auto',
                url = base and (base .. t.uploadPath) or nil,
                token = t.token,
            },
            overlay = overlayState(),
        })
    elseif m.op == 'ack' then
        DCE.nui('capture:ack', { id = m.id, seq = m.seq, ok = m.ok, next = m.next, reason = m.reason })
    elseif m.op == 'stop' or m.op == 'abort' or m.op == 'limit' then
        DCE.nui('capture:' .. m.op, { id = m.id, shutdown = m.shutdown == true })
        if m.op ~= 'limit' and active and active.id == m.id and m.op == 'abort' then active = nil end
    end
end)

-- Keep the burned-in overlay current (callsign, incident, recording state).
AddEventHandler('dutycam:v1:client:state', function()
    if not active then return end
    local st = overlayState()
    if st then
        st.logo = nil   -- unchanged during a recording; avoid resending it
        DCE.nui('capture:overlay', { id = active.id, overlay = st })
    end
end)

-- ── Recorder → server ─────────────────────────────────────────────────────

RegisterNUICallback('capture:started', function(data, respond)
    respond({ ok = true })
    if type(data) ~= 'table' or not active or data.id ~= active.id then return end
    data.location = location()
    sendServer('started', data)
end)

RegisterNUICallback('capture:chunk', function(data, respond)
    respond({ ok = true })
    if type(data) ~= 'table' or type(data.data) ~= 'string' then return end
    local kbps = (DCE.hello and DCE.hello.gameKBps or 512) * 1024
    TriggerLatentServerEvent('dutycam:evidence:capture', kbps, 'chunk', { id = data.id, seq = data.seq, data = data.data })
end)

RegisterNUICallback('capture:complete', function(data, respond)
    respond({ ok = true })
    if type(data) ~= 'table' then return end
    if active and active.id == data.id then active = nil end
    sendServer('complete', data)
end)

RegisterNUICallback('capture:error', function(data, respond)
    respond({ ok = true })
    if type(data) ~= 'table' then return end
    sendServer('error', data)
end)
