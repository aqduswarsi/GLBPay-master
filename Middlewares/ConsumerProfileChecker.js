require("dotenv").config();
const ConsumerModel = require('../Models/ConsumerModel');
const SECRET_KEY = process.env.SECRET_KEY;
const jwt = require('jsonwebtoken');

const fetchProfileConsumer = async (req, res, next) => { 
    try { 
        const token = req.header('Authorization');

        if (!token) {
            return res.status(401).json({ msg: "Sign in to continue." })
        }

        const jwt_token = token.replace("Bearer ", "");
        const is_verify = jwt.verify(jwt_token, SECRET_KEY);

        if (!is_verify.email) return res.status(401).json({ msg: "Invalid session" });
        const filter = { email: is_verify.email };
        if (is_verify.sub) filter._id = is_verify.sub;
        const fetchData = await ConsumerModel.findOne(filter).select({ password: 0 });

        if (!fetchData) {
            return res.status(404).json({ msg: "Consumer not found" });
        }

        req.cprofile = fetchData;
        next();
    } catch (error) {
        console.error(`Error from fetching the consumer details: ${error}`);
        return res.status(401).json({ msg: "Invalid token", error: error.message });
    }
}

module.exports = fetchProfileConsumer;