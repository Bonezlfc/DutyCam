--[[
    DutyCam · client/state.lua
    Reacts to state changes: overlay visibility, detectors, beeps and the
    pause-menu hide (checked every 250 ms only while the overlay is shown).
]]

DC = DC or {}

local pauseWatch = false
local hiddenByPause = false

local function overlayWanted()
    local st = DC.state
    if not st or not DC.config then return false end
    if not st.prefs or not st.prefs.overlayVisible then return false end
    local rec = st.recording and (st.recording.state == 'recording' or st.recording.state == 'stopping')
    if DC.config.overlay.showWhen == 'recording' then return rec end
    return st.camera.active or rec
end

function DC.refreshOverlay()
    local show = overlayWanted() and not DC.overlayHidden and not hiddenByPause
    DC.nui('overlay', { visible = show })
end

local function startPauseWatch()
    if pauseWatch or not DC.config.overlay.hideInPauseMenu then return end
    pauseWatch = true
    CreateThread(function()
        while pauseWatch do
            local paused = IsPauseMenuActive()
            if paused ~= hiddenByPause then
                hiddenByPause = paused
                DC.refreshOverlay()
            end
            Wait(250)
        end
    end)
end

function DC.onStateChanged(prev, st)
    DC.refreshOverlay()
    if overlayWanted() then startPauseWatch() else pauseWatch = false; hiddenByPause = false end
    DC.updateDetectors()
    DC.audioStateChanged(st)
end

function DC.setOverlayHidden(hidden)
    DC.overlayHidden = hidden and true or false
    DC.refreshOverlay()
end
