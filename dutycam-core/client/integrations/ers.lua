--[[
    DutyCam · client/integrations/ers.lua — optional ERS (night_ers) fallback

    The server listens to ERS's own integration events. This file adds a
    light polling fallback using ERS client exports, so duty and callout
    state stay correct even if an event is missed (e.g. DutyCam restarted
    mid-shift). Polls every pollOnShiftMs while on shift, pollOffShiftMs
    otherwise, and does nothing if ERS is not running.

    Exports used (all feature-detected, wrapped in pcall):
      getIsPlayerOnShift(), getPlayerActiveServiceType(),
      getIsPlayerAttachedToCallout(),
      getIsPlayerTrackingUnit()   -- removed from current ERS; used if present
]]

DC = DC or {}

local function call(res, name)
    local ok, result = pcall(function() return exports[res][name]() end)
    if ok then return result end
    return nil
end

local last = { onShift = nil, serviceType = nil, attached = nil, tracking = nil }

local function poll(cfg)
    local res = cfg.resource
    if GetResourceState(res) ~= 'started' then
        if last.onShift then
            last.onShift = false
            TriggerServerEvent('dutycam:core:integration', { source = 'ers', data = { onShift = false } })
        end
        return false
    end
    local onShift = call(res, 'getIsPlayerOnShift') == true
    local serviceType = onShift and call(res, 'getPlayerActiveServiceType') or nil
    if type(serviceType) ~= 'string' then serviceType = nil end
    if onShift ~= last.onShift or serviceType ~= last.serviceType then
        last.onShift, last.serviceType = onShift, serviceType
        TriggerServerEvent('dutycam:core:integration', { source = 'ers', data = { onShift = onShift, serviceType = serviceType } })
    end

    if onShift then
        local attached = call(res, 'getIsPlayerAttachedToCallout') == true
        if attached ~= last.attached then
            -- Only report the end of a callout from polling; starts come from
            -- ERS's OnAcceptedCalloutOffer event, which carries callout data.
            if last.attached == true and not attached then
                TriggerServerEvent('dutycam:core:trigger', { id = 'ers_callout', action = 'stop' })
            end
            last.attached = attached
        end
        local tracking = call(res, 'getIsPlayerTrackingUnit')
        if tracking ~= nil then
            tracking = tracking == true
            if tracking ~= last.tracking then
                last.tracking = tracking
                TriggerServerEvent('dutycam:core:trigger', { id = 'ers_tracking', action = tracking and 'start' or 'stop' })
            end
        end
    end
    return onShift
end

AddEventHandler('dutycam:v1:client:ready', function()
    local cfg = DC.config and DC.config.integrations and DC.config.integrations.ers
    if not cfg or not cfg.enabled then return end
    CreateThread(function()
        while true do
            local onShift = poll(cfg)
            Wait(onShift and cfg.pollOnShiftMs or cfg.pollOffShiftMs)
        end
    end)
end)
