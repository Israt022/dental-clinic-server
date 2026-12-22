"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const supabase_js_1 = require("@supabase/supabase-js");
const supabaseUrl = process.env.SUPABASE_URL;
const supabasePublishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;
if (!supabaseUrl || !supabasePublishableKey) {
    throw new Error("Supabase environment variables are missing!");
}
console.log("SUPABASE URL:", supabaseUrl);
const supabase = (0, supabase_js_1.createClient)(supabaseUrl, supabasePublishableKey, {
    auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
    },
});
exports.default = supabase;
