# Backend example

Run the dependency-free Node server from the `be-1` worktree:

```sh
node be-1/server.js
```

Open <http://127.0.0.1:3000/> for the JSON greeting or <http://127.0.0.1:3000/health> for its health check.

To run the second worktree alongside it:

```sh
PORT=3001 node be-2/server.js
```
