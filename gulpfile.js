const { task, src, dest } = require('gulp');

task('build:icons', copyIcons);

function copyIcons() {
	// One stream for all icons, so that the task waits for every copy and fails if one of them fails.
	// Without "encoding: false" gulp 5 would read a PNG as text and damage it.
	return src(['nodes/**/*.{png,svg}', 'credentials/**/*.{png,svg}'], { base: '.', encoding: false }).pipe(
		dest('dist'),
	);
}
