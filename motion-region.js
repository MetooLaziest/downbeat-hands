// Aggregate changed pixels into 4 × 4 tiles during the original frame scan.
// Only ambiguous frames need a connected-component search over this small grid.
export class MotionRegions {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.columns = Math.ceil(width / 4);
    this.rows = Math.ceil(height / 4);
    const size = this.columns * this.rows;
    this.count = new Uint16Array(size);
    this.xSum = new Uint32Array(size);
    this.ySum = new Uint32Array(size);
    this.queue = new Uint32Array(size);
    this.visited = new Uint8Array(size);
  }

  clear() {
    this.count.fill(0);
    this.xSum.fill(0);
    this.ySum.fill(0);
  }

  add(x, y) {
    const tile = (y >> 2) * this.columns + (x >> 2);
    this.count[tile]++;
    this.xSum[tile] += x;
    this.ySum[tile] += y;
  }

  find(anchor, minimum, connected) {
    this.visited.fill(0);
    this.hasCluster = false;
    let best = null, bestScore = 0, second = 0;
    for (let seed = 0; seed < this.count.length; seed++) {
      if (this.count[seed] < 4 || this.visited[seed]) continue;
      let mass = 0, sumX = 0, sumY = 0, length = 1;
      let minX = this.columns, maxX = 0, minY = this.rows, maxY = 0;
      this.visited[seed] = 1;
      this.queue[0] = seed;
      for (let head = 0; head < length; head++) {
        const tile = this.queue[head];
        const x = tile % this.columns, y = Math.floor(tile / this.columns);
        mass += this.count[tile];
        sumX += this.xSum[tile];
        sumY += this.ySum[tile];
        minX = Math.min(x, minX); maxX = Math.max(x, maxX);
        minY = Math.min(y, minY); maxY = Math.max(y, maxY);
        for (let row = Math.max(0, y - 1); row <= Math.min(this.rows - 1, y + 1); row++) {
          for (let col = Math.max(0, x - 1); col <= Math.min(this.columns - 1, x + 1); col++) {
            const adjacent = row * this.columns + col;
            if (this.count[adjacent] < 4 || this.visited[adjacent]) continue;
            this.visited[adjacent] = 1;
            this.queue[length++] = adjacent;
          }
        }
      }
      const boxWidth = (maxX - minX + 1) * 4, boxHeight = (maxY - minY + 1) * 4;
      if (mass < minimum) continue;
      this.hasCluster = true;
      if (boxWidth > this.width * 0.34 || boxHeight > this.height * 0.48) continue;
      const x = sumX / mass / (this.width - 1), y = sumY / mass / (this.height - 1);
      if (anchor && !connected(anchor, x, y)) continue;
      const distance = anchor ? Math.abs(x - anchor.x) * 2 + Math.abs(y - anchor.y) : 0;
      const score = mass / (1 + distance * 6);
      if (score > bestScore) {
        second = bestScore;
        bestScore = score;
        best = { x, y };
      } else second = Math.max(second, score);
    }
    // If two patches offer similarly strong evidence, wait instead of switching hands.
    return bestScore > second * 1.25 ? best : null;
  }
}
