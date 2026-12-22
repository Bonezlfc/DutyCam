--[[
    DutyCam · server/bridge.lua
    Hands the Lua configuration tables to the JavaScript server runtime of this
    resource. Server-only; contains no logic.
]]

exports('__dutycamConfigBundle', function()
    return {
        config  = Config or {},
        locales = Locales or {},
    }
end)
