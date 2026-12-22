--[[
    DutyCam · client/detectors.lua
    Client-side trigger detectors. They only run while the player is on duty
    and the server says the trigger is enabled for them (state.triggerFlags),
    and they only report — the server decides whether to record.

      weapon_discharge   cheap check every 250 ms for a firearm in hand;
                         per-frame IsPedShooting only while one is held
      emergency_lights   1 s check of the siren/lights of the driven
                         emergency vehicle (vehicle class 18)
      custom triggers    client events listed in config CustomTriggers
]]

DC = DC or {}

local weaponRunning = false
local lightsRunning = false
local lightsActive = false
local lastShotReport = 0
-- Generation counters: a restarted detector never runs twice even if the old
-- thread has not noticed the stop yet.
local weaponGen, lightsGen = 0, 0

local function flag(id)
    local st = DC.state
    return st and st.triggerFlags and st.triggerFlags[id] == true
end

local function onDuty()
    return DC.state and DC.state.duty and DC.state.duty.onDuty
end

local function report(id, action, context)
    TriggerServerEvent('dutycam:core:trigger', { id = id, action = action, context = context })
end

local function weaponLoop(gen)
    while weaponRunning and gen == weaponGen do
        local sleep = 250
        local ped = PlayerPedId()
        -- IsPedArmed flag 4 = firearms (1 = melee, 2 = explosives).
        if IsPedArmed(ped, 4) then
            sleep = 0
            if IsPedShooting(ped) then
                local now = GetGameTimer()
                if now - lastShotReport > 2000 then
                    lastShotReport = now
                    report('weapon_discharge', 'pulse', { weapon = GetSelectedPedWeapon(ped), detectedBy = 'client' })
                end
            end
        end
        Wait(sleep)
    end
end

local function lightsLoop(gen)
    while lightsRunning and gen == lightsGen do
        local active = false
        local ped = PlayerPedId()
        local veh = GetVehiclePedIsIn(ped, false)
        if veh ~= 0 and GetPedInVehicleSeat(veh, -1) == ped and GetVehicleClass(veh) == 18 then
            active = IsVehicleSirenOn(veh)
        end
        if active ~= lightsActive then
            lightsActive = active
            report('emergency_lights', active and 'start' or 'stop', active and { vehicle = GetDisplayNameFromVehicleModel(GetEntityModel(GetVehiclePedIsIn(PlayerPedId(), false))) } or nil)
        end
        Wait(1000)
    end
end

function DC.startDetectors() DC.updateDetectors() end

--- Starts/stops each detector thread to match duty + server flags.
function DC.updateDetectors()
    local duty = DC.ready and onDuty()
    local wantWeapon = duty and flag('weapon_discharge')
    local wantLights = duty and flag('emergency_lights')
    if wantWeapon and not weaponRunning then
        weaponRunning = true
        weaponGen = weaponGen + 1
        local gen = weaponGen
        CreateThread(function() weaponLoop(gen) end)
    elseif not wantWeapon then
        weaponRunning = false
    end
    if wantLights and not lightsRunning then
        lightsRunning = true
        lightsGen = lightsGen + 1
        local gen = lightsGen
        CreateThread(function() lightsLoop(gen) end)
    elseif not wantLights and lightsRunning then
        lightsRunning = false
        if lightsActive then
            lightsActive = false
            report('emergency_lights', 'stop')
        end
    end
end

--- Admin-defined client event triggers (config/recording.lua → CustomTriggers).
function DC.registerClientListeners()
    for _, l in ipairs(DC.listeners or {}) do
        AddEventHandler(l.event, function()
            if onDuty() then report(l.trigger, l.action, { event = l.event }) end
        end)
        DC.debug(('custom trigger %s listens to client event %s'):format(l.trigger, l.event))
    end
end

--- Client export PulseTrigger: lets client scripts report allow-listed triggers.
function DC.reportTrigger(id, action, context)
    if type(id) ~= 'string' or (action ~= 'pulse' and action ~= 'start' and action ~= 'stop') then return false end
    report(id, action, type(context) == 'table' and context or nil)
    return true
end
