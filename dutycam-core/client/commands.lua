--[[
    DutyCam · client/commands.lua
    Commands and key mappings (players can rebind them in
    Settings → Key Bindings → FiveM). Registered once, after the server
    sent the configuration.
]]

DC = DC or {}

local registered = false

local function addCommand(name, description, key, handler)
    if not name or name == false then return end
    RegisterCommand(name, handler, false)
    if key and key ~= '' then
        RegisterKeyMapping(name, description, 'keyboard', key)
    end
    TriggerEvent('chat:addSuggestion', '/' .. name, description)
end

function DC.registerCommands()
    if registered then return end
    registered = true
    local c = DC.config.commands
    local k = DC.config.keybinds

    addCommand(c.settings, DC.t('cmd_settings'), k.settings, function()
        if DC.settingsOpen then DC.closeSettings() else DC.openSettings() end
    end)

    addCommand(c.toggleCamera, DC.t('cmd_camera'), k.toggleCamera, function()
        TriggerServerEvent('dutycam:core:camera', { action = 'toggle' })
    end)

    addCommand(c.record, DC.t('cmd_record'), k.record, function()
        TriggerServerEvent('dutycam:core:record', { action = 'toggle' })
    end)

    -- Duty has no default key: /dutycamduty [department]
    if c.duty then
        RegisterCommand(c.duty, function(_, args)
            local dept = args[1] and tostring(args[1]):lower() or nil
            if dept == 'off' then
                TriggerServerEvent('dutycam:core:duty', { action = 'off' })
            else
                TriggerServerEvent('dutycam:core:duty', { action = dept and 'on' or 'toggle', department = dept })
            end
        end, false)
        TriggerEvent('chat:addSuggestion', '/' .. c.duty, DC.t('cmd_duty'), { { name = 'department', help = DC.t('cmd_duty_arg') } })
    end
end
