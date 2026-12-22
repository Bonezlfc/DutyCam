--[[
    DutyCam · client/audio.lua
    Sound cues and the periodic recording beep.

    Beeps are scheduled from replicated state bags (player.state.dutycam), so
    every client times beeps from the same server-side recording start and no
    network traffic is needed per beep. One thread sleeps until the next due
    beep and exits when nobody nearby is recording.
]]

DC = DC or {}

local recorders = {}        -- serverId -> recStart (server epoch ms)
local beepThread = false

local function profileSounds()
    local st = DC.state
    if not st or not DC.config then return nil end
    local prof = DC.config.profiles[st.prefs and st.prefs.profile or '']
    return prof and prof.sounds or nil
end

--- Plays a named cue for the local player (powerOn, powerOff, recordStart, recordStop).
function DC.playCue(cue)
    local prefs = DC.state and DC.state.prefs
    if not prefs then return end
    if (cue == 'powerOn' or cue == 'powerOff') and not prefs.powerSounds then return end
    if (cue == 'recordStart' or cue == 'recordStop') and not prefs.recordSounds then return end
    local sounds = profileSounds()
    local file = sounds and sounds[cue]
    if file then DC.nui('sound', { file = file, volume = (prefs.volume or 70) / 100 }) end
end

--- Plays a sound file from html/sounds at a 0..1 volume (export PlaySound).
function DC.playSound(file, volume)
    if type(file) ~= 'string' or not file:match('^[%w_%-/]+%.%a+$') or file:find('%.%.') then return false end
    DC.nui('sound', { file = file, volume = math.max(0.0, math.min(1.0, tonumber(volume) or 0.7)) })
    return true
end

local function beepFor(serverId)
    local prefs = DC.state and DC.state.prefs
    if not prefs or not DC.config then return end
    local beepCfg = DC.config.beep
    local base = (prefs.volume or 70) / 100 * (beepCfg.volume or 0.35)
    local myId = GetPlayerServerId(PlayerId())
    local sounds = profileSounds()
    local file = sounds and sounds.beep or 'standard_beep.wav'
    if serverId == myId then
        if prefs.ownBeep then DC.nui('sound', { file = file, volume = base }) end
        return
    end
    if not prefs.hearOtherBeeps then return end
    local player = GetPlayerFromServerId(serverId)
    if player == -1 then return end
    local ped = GetPlayerPed(player)
    if ped == 0 or not DoesEntityExist(ped) then return end
    local dist = #(GetEntityCoords(PlayerPedId()) - GetEntityCoords(ped))
    local range = beepCfg.range or 15.0
    if dist > range then return end
    local falloff = 1.0 - (dist / range)
    DC.nui('sound', { file = file, volume = base * falloff * falloff })
end

local function nextBeepDelay()
    local interval = (DC.config.beep.intervalSeconds or 120) * 1000
    local now = DC.serverNow()
    local soonest, due = nil, {}
    for id, start in pairs(recorders) do
        local elapsed = now - start
        local k = math.floor(elapsed / interval) + 1
        local at = start + k * interval
        local wait = at - now
        if wait <= 150 then due[#due + 1] = id end
        if not soonest or wait < soonest then soonest = wait end
    end
    return soonest, due
end

local function ensureBeepThread()
    if beepThread or not DC.config or not DC.config.beep.enabled then return end
    if next(recorders) == nil then return end
    beepThread = true
    CreateThread(function()
        local lastFired = {}
        while next(recorders) ~= nil do
            local wait, due = nextBeepDelay()
            for _, id in ipairs(due) do
                local now = GetGameTimer()
                if not lastFired[id] or now - lastFired[id] > 1000 then
                    lastFired[id] = now
                    beepFor(id)
                end
            end
            Wait(math.max(200, math.min(wait or 5000, 5000)))
        end
        beepThread = false
    end)
end

AddStateBagChangeHandler('dutycam', nil, function(bagName, _, value)
    local player = GetPlayerFromStateBagName(bagName)
    if not player or player == 0 then return end
    local serverId = GetPlayerServerId(player)
    if type(value) == 'table' and value.recording and (value.recStart or 0) > 0 then
        recorders[serverId] = value.recStart
        ensureBeepThread()
    else
        recorders[serverId] = nil
    end
end)

--- Called when the local state changes (main.lua).
function DC.audioStateChanged(st)
    local myId = GetPlayerServerId(PlayerId())
    local rec = st and st.recording
    if rec and (rec.state == 'recording' or rec.state == 'stopping') and rec.startedAt then
        recorders[myId] = rec.startedAt
        ensureBeepThread()
    else
        recorders[myId] = nil
    end
end

AddEventHandler('onPlayerDropped', function(serverId)
    recorders[tonumber(serverId)] = nil
end)
