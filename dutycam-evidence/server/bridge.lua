--[[
    DutyCam Evidence · server/bridge.lua
    Hands the Lua configuration tables to the JavaScript server runtime of this
    resource. Server-only; contains no logic.
]]

exports('__dutycamEvidenceConfigBundle', function()
    return {
        config  = Config or {},
        locales = Locales or {},
    }
end)
