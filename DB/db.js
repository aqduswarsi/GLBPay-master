require("dotenv").config();
const mongoose = require("mongoose");

async function ConnectDB() {
    const url = process.env.DB_URL?.trim();
    if (!url) {
        console.error("Startup failed: DB_URL is missing or empty.");
        return false;
    }

    try {
        await mongoose.connect(url);
        console.log("Database connected successfully.");
        return true;
    } catch (error) {
        // Connection errors can contain credentials. Log only known categories.
        let reason = "Check DB_URL and database availability.";
        if (error.code === 18 || error.code === 8000) {
            reason = "Check database user credentials and authentication settings.";
        } else if (error.name === "MongoParseError") {
            reason = "Check the format of DB_URL.";
        } else if (error.name === "MongooseServerSelectionError") {
            reason = "Check cluster availability and network access.";
        }
        console.error("Database connection failed.", reason);
        return false;
    }
}

module.exports = ConnectDB;
