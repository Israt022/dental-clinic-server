import express from "express";
import cors from "cors";
import router from "./routes";
// import router from "./routes";

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/api", router);

app.get("/", (req, res) => {
  res.send({
    success: true,
    message: "Server is running!"
  });
});

export default app;

