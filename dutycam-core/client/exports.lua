--[[
    DutyCam · client/exports.lua — client API (version 1). See docs/API.md.
    Requests go to the server, which stays authoritative.
]]

DC = DC or {}

local B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
local function base64(data)
    local out = {}
    for i = 1, #data, 3 do
        local a, b, c = data:byte(i, i + 2)
        local n = (a << 16) | ((b or 0) << 8) | (c or 0)
        out[#out + 1] = B64:sub((n >> 18) + 1, (n >> 18) + 1)
            .. B64:sub(((n >> 12) & 63) + 1, ((n >> 12) & 63) + 1)
            .. (b and B64:sub(((n >> 6) & 63) + 1, ((n >> 6) & 63) + 1) or '=')
            .. (c and B64:sub((n & 63) + 1, (n & 63) + 1) or '=')
    end
    return table.concat(out)
end

local MIME = { svg = 'image/svg+xml', png = 'image/png', webp = 'image/webp' }
local logoCache = {}

--- Profile logo as a data: URL so other resources (evidence burn-in) can draw
--- it without cross-origin canvas restrictions.
local function logoData(file)
    if type(file) ~= 'string' or file == '' then return nil end
    if logoCache[file] ~= nil then return logoCache[file] or nil end
    local ext = file:match('%.(%a+)$')
    local raw = MIME[ext or ''] and LoadResourceFile(GetCurrentResourceName(), 'html/assets/logos/' .. file) or nil
    logoCache[file] = raw and ('data:' .. MIME[ext] .. ';base64,' .. base64(raw)) or false
    return logoCache[file] or nil
end

local function recState()
    return DC.state and DC.state.recording and DC.state.recording.state or 'idle'
end

exports('GetApiVersion', function() return 1 end)
exports('IsReady', function() return DC.ready end)
exports('IsCameraActive', function() return DC.state ~= nil and DC.state.camera.active == true end)
exports('IsRecording', function() local s = recState(); return s == 'recording' or s == 'stopping' end)
exports('GetState', function() return DC.state end)
exports('GetIdentity', function() return DC.state and DC.state.identity or nil end)
exports('SetOverlayVisible', function(visible) DC.setOverlayHidden(visible == false) end)
exports('PlaySound', function(file, volume) return DC.playSound(file, volume) end)
exports('Notify', function(text, kind)
    if type(text) ~= 'string' or text == '' then return false end
    DC.notify(text:sub(1, 300), (kind == 'success' or kind == 'error' or kind == 'warning') and kind or 'info')
    return true
end)
exports('RequestToggleCamera', function() TriggerServerEvent('dutycam:core:camera', { action = 'toggle' }) end)
exports('RequestStartRecording', function() TriggerServerEvent('dutycam:core:record', { action = 'start' }) end)
exports('RequestStopRecording', function() TriggerServerEvent('dutycam:core:record', { action = 'stop' }) end)
exports('OpenSettings', function(tab) DC.openSettings(type(tab) == 'string' and tab or nil) end)
exports('PulseTrigger', function(id, context) return DC.reportTrigger(id, 'pulse', context) end)
exports('ActivateTrigger', function(id, context) return DC.reportTrigger(id, 'start', context) end)
exports('DeactivateTrigger', function(id, context) return DC.reportTrigger(id, 'stop', context) end)

--- Everything an evidence recorder needs to burn the overlay into footage.
exports('GetOverlayState', function()
    local st = DC.state
    if not st or not DC.config then return nil end
    return {
        v = 1,
        profile = DC.config.profiles[st.prefs.profile],
        profileId = st.prefs.profile,
        logo = logoData(DC.config.profiles[st.prefs.profile] and DC.config.profiles[st.prefs.profile].logo),
        prefs = st.prefs,
        identity = st.identity,
        recording = st.recording,
        incident = st.incident,
        branding = DC.config.branding,
        strings = { overlay_rec = DC.strings.overlay_rec, overlay_ready = DC.strings.overlay_ready },
        serverTimeZone = DC.serverTimeZone,
        serverOffset = DC.serverOffset,
    }
end)
