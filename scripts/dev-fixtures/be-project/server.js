const { createServer } = require("node:http");

const host = "127.0.0.1";
const port = Number(process.env.PORT ?? 3000);

const server = createServer((request, response) => {
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  if (request.url === "/") {
    response.end(JSON.stringify({ message: "Hello from be-project!" }));
  } else if (request.url === "/health") {
    response.end(JSON.stringify({ status: "ok" }));
  } else {
    response.statusCode = 404;
    response.end(JSON.stringify({ error: "Not found" }));
  }
});

server.listen(port, host, () => {
  console.log(`Listening on http://${host}:${server.address().port}`);
});
