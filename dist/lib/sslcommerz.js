"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getSslCommerzConfig = getSslCommerzConfig;
exports.initSslCommerzSession = initSslCommerzSession;
exports.validateSslCommerzTransaction = validateSslCommerzTransaction;
function getSslCommerzConfig() {
    const storeId = process.env.SSLCOMMERZ_STORE_ID?.trim();
    const storePassword = process.env.SSLCOMMERZ_STORE_PASSWORD?.trim();
    const isLive = process.env.SSLCOMMERZ_IS_LIVE === "true";
    if (!storeId || !storePassword) {
        throw new Error("SSLCommerz credentials are not configured. Set SSLCOMMERZ_STORE_ID and SSLCOMMERZ_STORE_PASSWORD in backend .env.");
    }
    return {
        storeId,
        storePassword,
        isLive,
        baseUrl: isLive
            ? "https://securepay.sslcommerz.com"
            : "https://sandbox.sslcommerz.com",
    };
}
async function initSslCommerzSession(params) {
    const config = getSslCommerzConfig();
    const body = new URLSearchParams({
        store_id: config.storeId,
        store_passwd: config.storePassword,
        total_amount: params.totalAmount.toFixed(2),
        currency: params.currency ?? "BDT",
        tran_id: params.tranId,
        success_url: params.successUrl,
        fail_url: params.failUrl,
        cancel_url: params.cancelUrl,
        ipn_url: params.ipnUrl,
        shipping_method: "NO",
        num_of_item: "1",
        product_name: params.productName.slice(0, 250),
        product_category: "Healthcare",
        product_profile: "non-physical-goods",
        cus_name: params.customerName.slice(0, 50),
        cus_email: params.customerEmail.slice(0, 50),
        cus_add1: "Dhaka",
        cus_city: "Dhaka",
        cus_postcode: "1200",
        cus_country: "Bangladesh",
        cus_phone: params.customerPhone.slice(0, 20),
    });
    const response = await fetch(`${config.baseUrl}/gwprocess/v4/api.php`, {
        method: "POST",
        headers: {
            "Content-Type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
    });
    const data = (await response.json());
    if (!response.ok || data.status !== "SUCCESS" || !data.GatewayPageURL) {
        throw new Error(data.failedreason ||
            "Failed to initialize SSLCommerz payment session.");
    }
    return data;
}
async function validateSslCommerzTransaction(valId) {
    const config = getSslCommerzConfig();
    const query = new URLSearchParams({
        val_id: valId,
        store_id: config.storeId,
        store_passwd: config.storePassword,
        v: "1",
        format: "json",
    });
    const response = await fetch(`${config.baseUrl}/validator/api/validationserverAPI.php?${query.toString()}`, {
        method: "GET",
    });
    if (!response.ok) {
        throw new Error("SSLCommerz validation API request failed.");
    }
    return (await response.json());
}
