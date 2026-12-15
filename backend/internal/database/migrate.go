package database

import (
	"database/sql"
	"embed"
)

//go:embed schema.sql
var schema embed.FS

func Migrate(db *sql.DB) error {
	migration, err := schema.ReadFile("schema.sql")
	if err != nil {
		return err
	}
	_, err = db.Exec(string(migration))
	return err
}
