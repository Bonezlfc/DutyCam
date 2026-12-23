--[[
    DutyCam · client/audio.lua
    Sound cues, the periodic recording beep, and both of those for cameras
    near you.

    Everything another player's camera does reaches this client through their
    replicated state bag (player.state.dutycam), so no event is sent per
    sound:
      · recStart times the beep. Every client counts from the same
        server-side recording start. One thread sleeps until the next due beep
        and exits when nobody nearby is recording.
      · cues is a short numbered log of power and record sounds. Each number
        plays once, and only while it is fresh, so a client that sees the bag
        late (it just joined, or the player just came into range) doesn't
        play old news.
    Nearby sounds use the wearer's camera sounds (their profile), so you hear
    their camera, not yours.
]]

DC = DC or {}

local recorders = {}        -- serverId -> recStart (server epoch ms)
local bagProfile = {}       -- serverId -> profile their camera uses
local heardCue = {}         -- serverId -> number of the last cue handled
local beepThread = false

local CUE_FRESH_MS = 4000   -- older than this, a cue is history, not a sound

local function soundsOf(profileId)
    if not DC.config or type(profileId) ~= 'string' then return nil end
    local prof = DC.config.profiles[profileId]
    return prof and prof.sounds or nil
end

local function profileSounds()
    local st = DC.state
    return soundsOf(st and st.prefs and st.prefs.profile)
end

--- How loud another player's camera is from here, 0..1, or nil when out of range.
local function falloffTo(serverId, range)
    local player = GetPlayerFromServerId(serverId)
    if player == -1 then return nil end
    local ped = GetPlayerPed(player)
    if ped == 0 or not DoesEntityExist(ped) then return nil end
    local dist = #(GetEntityCoords(PlayerPedId()) - GetEntityCoords(ped))
    if dist > range then return nil end
    local f = 1.0 - (dist / range)
    return f * f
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
    local own = profileSounds()
    if serverId == GetPlayerServerId(PlayerId()) then
        if prefs.ownBeep then DC.nui('sound', { file = own and own.beep or 'standard_beep.wav', volume = base }) end
        return
    end
    if not prefs.hearOtherBeeps then return end
    local falloff = falloffTo(serverId, beepCfg.range or 15.0)
    if not falloff then return end
    local theirs = soundsOf(bagProfile[serverId]) or own
    DC.nui('sound', { file = theirs and theirs.beep or 'standard_beep.wav', volume = base * falloff })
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

--- Plays the power and record sounds another player's camera just made, if they are near.
local function nearbyCues(serverId, value)
    local cues = type(value) == 'table' and type(value.cues) == 'table' and value.cues or {}
    local last = heardCue[serverId] or 0
    local newest = 0
    for _, c in ipairs(cues) do
        if type(c) == 'table' and type(c.n) == 'number' and c.n > newest then newest = c.n end
    end
    if newest < last then last = 0 end             -- numbering restarted (dutycam-core restarted)
    heardCue[serverId] = math.max(last, newest)
    if newest <= last then return end
    if serverId == GetPlayerServerId(PlayerId()) then return end   -- your own come with your state
    local cfg = DC.config and DC.config.nearbySounds
    local prefs = DC.state and DC.state.prefs
    if not DC.ready or not cfg or not cfg.enabled or not prefs or not prefs.hearOtherCues then return end
    local sounds = soundsOf(value.profile)
    if not sounds then return end
    local falloff = falloffTo(serverId, cfg.range or 15.0)
    if not falloff then return end
    local now = DC.serverNow()
    local volume = (prefs.volume or 70) / 100 * (cfg.volume or 0.5) * falloff
    for _, c in ipairs(cues) do
        if type(c) == 'table' and type(c.n) == 'number' and c.n > last
            and math.abs(now - (tonumber(c.at) or 0)) <= CUE_FRESH_MS then
            local file = type(c.cue) == 'string' and sounds[c.cue]
            if file then DC.nui('sound', { file = file, volume = volume }) end
        end
    end
end

AddStateBagChangeHandler('dutycam', nil, function(bagName, _, value)
    local player = GetPlayerFromStateBagName(bagName)
    if not player or player == 0 then return end
    local serverId = GetPlayerServerId(player)
    bagProfile[serverId] = type(value) == 'table' and value.profile or nil
    if type(value) == 'table' and value.recording and (value.recStart or 0) > 0 then
        recorders[serverId] = value.recStart
        ensureBeepThread()
    else
        recorders[serverId] = nil
    end
    nearbyCues(serverId, value)
end)

--- Called when the local state changes (main.lua).
function DC.audioStateChanged(st)
    local myId = GetPlayerServerId(PlayerId())
    local rec = st and st.recording
    if rec and (rec.state == 'recording' or rec.state == 'stopping') and rec.startedAt then
        recorders[myId] = rec.startedAt
    else
        recorders[myId] = nil
    end
    -- Also starts beeps for cameras seen before the config arrived.
    ensureBeepThread()
end

AddEventHandler('onPlayerDropped', function(serverId)
    serverId = tonumber(serverId)
    recorders[serverId] = nil
    bagProfile[serverId] = nil
    heardCue[serverId] = nil
end)
