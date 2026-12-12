// PocketCode sample: JavaScript (Node.js)
//
// Run it: tap ▶ at the top of the screen.
//
// Expected output:
//   Hi Ana
//   Hi Ben
//   Total: 15
//   Evens: [ 2, 4 ]

function greet(name) {
  return `Hi ${name}`;
}

for (const name of ["Ana", "Ben"]) {
  console.log(greet(name));
}

const numbers = [1, 2, 3, 4, 5];
console.log("Total:", numbers.reduce((sum, n) => sum + n, 0));
console.log("Evens:", numbers.filter((n) => n % 2 === 0));
