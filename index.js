/**
 * WhatsApp Ride Alert Bot - Backend
 * 
 * This script connects to WhatsApp using whatsapp-web.js and uses the Google Gemini API
 * to monitor group chats for ride requests. If a ride request for a distance greater
 * than 10 miles is detected, it sends an alert to a specified number.
 * 
 * --- SETUP ---
 * 1. Install dependencies:
 *    npm install whatsapp-web.js @google/genai dotenv qrcode-terminal
 * 
 * 2. Create a `.env` file in the same directory with the following content:
 *    GEMINI_API_KEY="YOUR_GEMINI_API_KEY"
 *    ALERT_NUMBER="13142242329@c.us" 
 *    (IMPORTANT: Replace with the full WhatsApp number for alerts. Format: [country_code][number]@c.us. NO '+', spaces, or dashes.)
 * 
 * 3. Run the script:
 *    node backend.js
 * 
 * 4. Scan the QR code printed in the terminal with your WhatsApp mobile app
 *    (Link a device -> Scan QR code).
 */

require('dotenv').config();
const { Client, LocalAuth } = require('whatsapp-web.js');
const { GoogleGenAI } = require('@google/genai');
const qrcode = require('qrcode-terminal');

// --- 1. CONFIGURATION & VALIDATION ---

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const ALERT_NUMBER = process.env.ALERT_NUMBER ? process.env.ALERT_NUMBER.trim() : null;

if (!GEMINI_API_KEY || !ALERT_NUMBER) {
    console.error('Error: Missing required environment variables. Please check your .env file for GEMINI_API_KEY and ALERT_NUMBER.');
    process.exit(1);
}

if (!/^\d+@c\.us$/.test(ALERT_NUMBER)) {
    console.error(`Error: The ALERT_NUMBER format is invalid. It should be in the format [countrycode][number]@c.us (e.g., "13142242329@c.us"). Current value: "${ALERT_NUMBER}"`);
    process.exit(1);
}

const SYSTEM_INSTRUCTION = `
You are an assistant that reads WhatsApp group messages to identify ride requests.
Your task is to analyze the message and determine if it's a request for a ride.

If the message is about a ride:
- Extract the source and destination addresses.
- Calculate the distance between them in miles. This is a hypothetical calculation; provide a realistic but made-up number.
- If the calculated distance is greater than 10 miles, you MUST reply with the exact format: "SEND ALERT: [source] to [destination], [distance] miles". For example: "SEND ALERT: 123 Main St, Springfield to 456 Oak Ave, Shelbyville, 15 miles".
- If the distance is 10 miles or less, you MUST reply with only the text "NOT RIDE".

If the message is NOT about a ride request, you MUST reply with only the text "NOT RIDE".

Do not add any other text, explanation, or pleasantries to your response. Only output "SEND ALERT: ..." or "NOT RIDE".
`;

// --- 2. INITIALIZE CLIENTS ---

// Initialize Gemini AI
const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });
let chatInstance; // Will be initialized when WhatsApp is ready

// Initialize WhatsApp Client
const client = new Client({
    authStrategy: new LocalAuth(), // Persists session so you don't have to scan QR every time
    puppeteer: {
        headless: true, // Set to false if you want to see the browser for debugging
        executablePath: '/usr/bin/chromium-browser',
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-accelerated-2d-canvas',
            '--no-first-run',
            '--no-zygote',
            '--disable-gpu'
        ],
    },
});

// --- 3. WHATSAPP EVENT HANDLERS ---

client.on('qr', qr => {
    console.log('QR Code Received, scan it with your phone!');
    qrcode.generate(qr, { small: true });
});

client.on('ready', async () => {
    console.log('WhatsApp client authenticated. Client is ready!');
    try {
        // Create Gemini chat instance once WhatsApp is ready
        chatInstance = ai.chats.create({
            model: 'gemini-2.5-flash',
            config: {
                systemInstruction: SYSTEM_INSTRUCTION,
                temperature: 0, // Set to 0 for deterministic, instruction-following behavior
            }
        });
        console.log('Gemini chat instance initialized successfully.');
    } catch (error) {
        console.error('Failed to initialize Gemini chat instance:', error);
        // Consider exiting or implementing a retry mechanism
        process.exit(1);
    }
});

client.on('message', async msg => {
    // Only process messages from groups (ID ends with @g.us)
    if (msg.from.endsWith('@g.us')) {
        const chat = await msg.getChat();
        console.log(`[${new Date().toLocaleTimeString()}] Group message in "${chat.name}" from ${msg.author || msg.from}: "${msg.body}"`);
        await handleGroupMessage(msg);
    }
});

client.on('disconnected', (reason) => {
    console.log('Client was logged out', reason);
    // You might want to handle reconnection or cleanup here
});

// --- 4. CORE LOGIC ---

/**
 * Handles incoming group messages by sending them to the Gemini API
 * and processing the response.
 * @param {import('whatsapp-web.js').Message} msg The message object from whatsapp-web.js
 */
async function handleGroupMessage(msg) {
    if (!chatInstance) {
        console.error('Gemini chat instance is not ready. Skipping message.');
        return;
    }

    try {
        const stream = await chatInstance.sendMessageStream({ message: msg.body });
        let aiOutput = '';

        for await (const chunk of stream) {
            // Check for chunk and text property existence
            if (chunk && typeof chunk.text === 'string') {
                aiOutput += chunk.text;
            }
        }

        aiOutput = aiOutput.trim();
        if (!aiOutput) {
            console.log('Gemini returned empty or invalid output.');
            return;
        }

        console.log(`Gemini response: "${aiOutput}"`);

        if (aiOutput.startsWith('SEND ALERT')) {
            const alertText = aiOutput.replace('SEND ALERT:', '').trim();
            const chat = await msg.getChat();
            const fullAlertMessage = `🚗 *Ride Alert from Group "${chat.name}"*\n\n${alertText}`;

            // Send the alert directly to the number specified in .env
            // This number MUST be in the format: [countrycode][number]@c.us
            try {
                await client.sendMessage(ALERT_NUMBER, fullAlertMessage);
                console.log(`✅ Alert sent to ${ALERT_NUMBER}: ${alertText}`);
            } catch (sendError) {
                console.error(`❌ Failed to send alert to ${ALERT_NUMBER}. Please ensure the number is correct and is a valid WhatsApp user. Error:`, sendError);
            }

        } else if (aiOutput === 'NOT RIDE') {
            console.log('Message was not a ride request.');
        } else {
            console.warn(`Unrecognized Gemini output: "${aiOutput}"`);
        }
    } catch (error) {
        console.error('Error handling message with Gemini API:', error);
    }
}

// --- 5. START THE BOT ---

console.log('Initializing WhatsApp client...');
client.initialize().catch(err => {
    console.error('Client initialization failed:', err);
});
